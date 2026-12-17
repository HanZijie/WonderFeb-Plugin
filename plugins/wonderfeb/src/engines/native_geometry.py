"""Native OCCT geometry worker, run by the CadQuery interpreter in an isolated cwd.

Re-read the original file and replay the ordered local operations on every build.
The render mesh is disposable. Surface queries operate on exact trimmed faces.
"""
import json
import os
from math import dist, isfinite
from pathlib import Path
import sys

from OCP.BinTools import BinTools
from OCP.Bnd import Bnd_Box
from OCP.BRep import BRep_Builder, BRep_Tool
from OCP.BRepAdaptor import BRepAdaptor_Surface
from OCP.BRepAlgoAPI import BRepAlgoAPI_Cut, BRepAlgoAPI_Fuse
from OCP.BRepBndLib import BRepBndLib
from OCP.BRepBuilderAPI import BRepBuilderAPI_MakeVertex, BRepBuilderAPI_Sewing
from OCP.BRepCheck import BRepCheck_Analyzer
from OCP.BRepClass import BRepClass_FaceClassifier
from OCP.BRepExtrema import BRepExtrema_DistShapeShape, BRepExtrema_IsInFace
from OCP.BRepGProp import BRepGProp
from OCP.BRepLib import BRepLib
from OCP.BRepLProp import BRepLProp_SLProps
from OCP.BRepMesh import BRepMesh_IncrementalMesh
from OCP.BRepOffset import BRepOffset_MakeOffset, BRepOffset_Mode
from OCP.BRepOffsetAPI import BRepOffsetAPI_MakeOffsetShape
from OCP.BRepPrimAPI import BRepPrimAPI_MakeBox, BRepPrimAPI_MakeCylinder
from OCP.BRepTools import BRepTools
from OCP.GeomAbs import GeomAbs_Intersection
from OCP.GProp import GProp_GProps
from OCP.IFSelect import IFSelect_RetDone
from OCP.IGESControl import IGESControl_Reader
from OCP.Interface import Interface_Static
from OCP.ShapeAnalysis import ShapeAnalysis_Surface
from OCP.ShapeFix import ShapeFix_Solid
from OCP.Standard import Standard_Failure
from OCP.STEPControl import STEPControl_Reader
from OCP.TopAbs import (TopAbs_FACE, TopAbs_SHELL, TopAbs_SOLID, TopAbs_REVERSED,
                        TopAbs_IN)
from OCP.TopExp import TopExp, TopExp_Explorer
from OCP.TopLoc import TopLoc_Location
from OCP.TopTools import TopTools_IndexedMapOfShape
from OCP.TopoDS import TopoDS, TopoDS_Shape
from OCP.gp import gp_Ax2, gp_Dir, gp_Pnt, gp_Pnt2d, gp_Vec

EPS = 1e-7
MAX_FACES = 20000
MAX_JSON = 32_000_000


def require(ok, message):
    if not ok:
        raise ValueError(message)


def scalar(value, name, lo=0.001, hi=100000):
    require(type(value) in (int, float) and isfinite(value) and lo <= value <= hi,
            f"{name} 必须在 {lo:g} 至 {hi:g} 范围内")
    return float(value)


def vector(values):
    require(isinstance(values, (tuple, list)) and len(values) == 3, "需要三维坐标")
    return [scalar(v, "坐标", -1e10, 1e10) for v in values]


def parts(shape, kind):
    # An indexed map avoids duplicates from edges shared by multiple faces and
    # resolves every face ID in the same order for build and project.
    entities = TopTools_IndexedMapOfShape()
    TopExp.MapShapes_s(shape, kind, entities)
    if kind == TopAbs_FACE:
        require(0 < entities.Extent() <= MAX_FACES, f"需要 1 到 {MAX_FACES} 个曲面")
    cast = {TopAbs_SOLID: TopoDS.Solid_s, TopAbs_FACE: TopoDS.Face_s,
            TopAbs_SHELL: TopoDS.Shell_s}[kind]
    return [cast(entities.FindKey(i)) for i in range(1, entities.Extent() + 1)]


def import_shape(name):
    require(name in ("source.step", "source.iges", "source.brep"), "原生文件类型无效")
    require(Path(name).is_file() and not Path(name).is_symlink(), "未找到原生几何文件")
    if name == "source.brep":
        s = TopoDS_Shape()
        with open(name, "rb") as stream:
            header = stream.read(2048)
        if b"Open CASCADE Topology" in header:
            ok = BinTools.Read_s(s, name)
        else:
            require(b"CASCADE Topology" in header, "无法识别 BREP 文件头")
            ok = BRepTools.Read_s(s, name, BRep_Builder())
        require(ok and not s.IsNull(), "无法读取 OCCT BREP 文件")
    else:
        # Basic single-file readers, never an XDE/STEPCAF assembly loader.
        reader = STEPControl_Reader() if name.endswith(".step") else IGESControl_Reader()
        Interface_Static.SetCVal_s("xstep.cascade.unit", "MM")
        require(reader.ReadFile(name) == IFSelect_RetDone, "文件损坏或无法识别几何格式")
        require(reader.TransferRoots() > 0, "未找到可独立导入的原生几何")
        s = reader.OneShape()
        require(not s.IsNull(), "文件没有可用的实体或曲面")
    parts(s, TopAbs_FACE)
    # Do not rely on triangulations cached inside exported BREP files.
    BRepTools.Clean_s(s)
    return s


def bounds(shape):
    b = Bnd_Box()
    BRepBndLib.AddOptimal_s(shape, b, False, False)
    require(not b.IsVoid() and not b.IsOpen(), "需要有界几何")
    values = b.Get()
    return {"min": vector(values[:3]), "max": vector(values[3:])}


def volume(shape):
    # OCCT volume integrals on open faces do not measure material.
    result = 0.0
    for solid in parts(shape, TopAbs_SOLID):
        p = GProp_GProps()
        BRepGProp.VolumeProperties_s(solid, p, 1e-6, True)
        result += abs(p.Mass())
    return result


def area(face):
    p = GProp_GProps()
    BRepGProp.SurfaceProperties_s(face, p, 1e-6)
    return p.Mass()


def kind(surface):
    return surface.GetType().name.removeprefix("GeomAbs_").upper().removesuffix("SURFACE")


def sampled(face, surface, uv, curvature=False):
    u, v = uv
    props = BRepLProp_SLProps(surface, u, v, 2 if curvature else 1, 1e-9)
    require(props.IsNormalDefined(), "该点为曲面奇点，无法确定法向，请选取邻近位置")
    sign = -1 if face.Orientation() == TopAbs_REVERSED else 1
    result = dict(point=vector(props.Value().Coord()), uv=[u, v],
                  normal=[sign * v for v in props.Normal().Coord()])
    if curvature and props.IsCurvatureDefined():
        principal = sorted([sign * props.MinCurvature(), sign * props.MaxCurvature()])
        if all(map(isfinite, principal)):
            result["curvature"] = dict(min=principal[0], max=principal[1],
                                       mean=sum(principal) / 2, gaussian=principal[0]*principal[1])
    return result


def closest(shape, point):
    v = BRepBuilderAPI_MakeVertex(gp_Pnt(*point)).Vertex()
    result = BRepExtrema_DistShapeShape(shape, v)
    require(result.IsDone() and result.NbSolution() > 0, "无法求得曲面上的最近点")
    return result


def project(faces, request, areas=None):
    index = request.get("faceIndex")
    require(type(index) is int and 0 <= index < len(faces), "所选面的索引无效，请重新选点")
    face = faces[index]
    approx = vector(request["point"])
    # Project against the *trimmed* face first. Projecting only on its support
    # surface would silently accept a point in a hole or outside the contour.
    ext = closest(face, approx)
    hit = ext.PointOnShape1(1)
    if ext.SupportTypeShape1(1) == BRepExtrema_IsInFace:
        uv = ext.ParOnFaceS1(1)
    else:
        uv = ShapeAnalysis_Surface(BRep_Tool.Surface_s(face)).ValueOfUV(hit, EPS).Coord()
    surface = BRepAdaptor_Surface(face)
    sample = sampled(face, surface, uv, True)
    require(dist(sample["point"], hit.Coord()) <= max(1e-5, BRep_Tool.Tolerance_s(face)*2),
            "曲面边界精度不足，请在面内重试")
    size = areas.get(index) if areas is not None else None
    if size is None:
        size = area(face)
        if areas is not None:
            areas[index] = size
    return dict(**sample, faceIndex=index, type=kind(surface), area=size, unit="mm",
                distance=dist(approx, sample["point"]))


def interior_sample(face, surface, poly):
    # Prefer the UV center, then centroids of interior mesh triangles for
    # trimmed surfaces (e.g. a washer with a central bore).
    u, v, w, t = BRepTools.UVBounds_s(face)
    options = [((u+v)/2, (w+t)/2)]
    if poly.HasUVNodes():
        for index in (poly.NbTriangles()//2+1, 1, poly.NbTriangles()):
            tri = poly.Triangle(index)
            nodes = [poly.UVNode(tri.Value(i)).Coord() for i in (1, 2, 3)]
            options.append(tuple(sum(coords)/3 for coords in zip(*nodes)))
    for uv in options:
        try:
            if BRepClass_FaceClassifier(face, gp_Pnt2d(*uv), EPS, True).State() == TopAbs_IN:
                return sampled(face, surface, uv)
        except (Standard_Failure, ValueError):
            pass
    return {}


def build(shape, tolerance, warnings):
    faces = parts(shape, TopAbs_FACE)
    solids = parts(shape, TopAbs_SOLID)
    mixed = bool(solids) and TopExp_Explorer(shape, TopAbs_FACE, TopAbs_SOLID).More()
    stats = dict(bounds=bounds(shape), area=0, volume=volume(shape), faces=len(faces),
                 solids=len(solids), shells=len(parts(shape, TopAbs_SHELL)),
                 surfaceOnly=not solids, mixed=mixed,
                 valid=True, unit="mm", triangles=0, tolerance=tolerance)
    if not solids:
        warnings.append("当前为开放曲面或面壳，体积为 0。请先加厚，或缝合闭壳后再作实体运算。")
    if len(solids) > 1:
        warnings.append("多个实体以单个设计定义导入。贯穿切除作用于轴线与之相交的全部实体。")
    if mixed:
        warnings.append("文件同时含实体和独立面，体积仅统计实体。请分开导入后再执行实体运算。")
    mesher = BRepMesh_IncrementalMesh(shape, tolerance, False, 0.25, False)
    require(mesher.IsDone(), "无法生成预览网格")
    meta, vertices, indices, face_ids = [], [], [], []
    for index, face in enumerate(faces):
        surface = BRepAdaptor_Surface(face)
        loc = TopLoc_Location()
        poly = BRep_Tool.Triangulation_s(face, loc)
        require(poly is not None and poly.NbTriangles(), f"第 {index+1} 个面无法生成可选择的预览")
        require(len(vertices)//3 + poly.NbNodes() <= 400000 and
                len(face_ids) + poly.NbTriangles() <= 500000, "预览网格过大，请调高网格公差或拆分文件")
        transform = loc.Transformation()
        offset = len(vertices)//3
        for i in range(1, poly.NbNodes() + 1):
            p = poly.Node(i).Transformed(transform)
            vertices.extend(round(x, 7) for x in p.Coord())
        reverse = face.Orientation() == TopAbs_REVERSED
        for tri in poly.Triangles():
            a, b, c = tri.Get()
            indices.extend([offset + a - 1, offset + (c if reverse else b) - 1,
                            offset + (b if reverse else c) - 1])
        face_ids.extend([index] * poly.NbTriangles())
        size = area(face)
        meta.append(dict(index=index, type=kind(surface), area=size,
                         **interior_sample(face, surface, poly)))
        stats["area"] += size
    stats["triangles"] = len(face_ids)
    return dict(stats=stats, mesh=dict(vertices=vertices, indices=indices, faceIds=face_ids),
                faces=meta, warnings=warnings)


def checked(shape):
    require(not shape.IsNull() and BRepCheck_Analyzer(shape).IsValid(), "几何拓扑无效，无法采用")
    return shape


def sew(shape, tolerance):
    require(not parts(shape, TopAbs_SOLID), "缝合只接受尚未形成实体的曲面或面壳")
    builder = BRepBuilderAPI_Sewing(tolerance)
    faces = parts(shape, TopAbs_FACE)
    for face in faces:
        builder.Add(face)
    builder.Perform()
    result = checked(builder.SewedShape())
    require(len(parts(result, TopAbs_FACE)) >= len(faces), "缝合导致曲面丢失，请减小公差")
    shells = parts(result, TopAbs_SHELL)
    if len(shells) == 1 and len(parts(shells[0], TopAbs_FACE)) == len(faces):
        if BRep_Tool.IsClosed_s(shells[0]):
            return checked(ShapeFix_Solid().SolidFromShell(shells[0]))
    require(bool(shells), "未找到可缝合的相邻曲面")
    return result


def thicken(shape, feature):
    require(not parts(shape, TopAbs_SOLID), "加厚需要开放曲面或开放面壳")
    faces, shells = parts(shape, TopAbs_FACE), parts(shape, TopAbs_SHELL)
    if len(faces) == 1:
        sheet = faces[0]
    else:
        require(len(shells) == 1 and len(parts(shells[0], TopAbs_FACE)) == len(faces),
                "请先缝合为一个连续面壳，再加厚")
        sheet = shells[0]
    require(not BRep_Tool.IsClosed_s(sheet) or len(faces) == 1, "封闭面壳请先缝合成实体")
    gap = scalar(feature.get("offset", 0), "法向偏移", -100000)
    size = scalar(feature["thickness"], "厚度", -100000)
    require(abs(size) >= 0.001, "厚度绝对值至少为 0.001 mm")
    if gap:
        builder = BRepOffsetAPI_MakeOffsetShape()
        if len(faces) == 1:
            builder.PerformBySimple(sheet, gap)
        else:
            builder.PerformByJoin(sheet, gap, 1e-6, Join=GeomAbs_Intersection)
        require(builder.IsDone(), "无法按给定间隙偏移，请减小偏移或检查曲率")
        sheet = checked(builder.Shape())
    builder = BRepOffset_MakeOffset()
    builder.Initialize(sheet, size, 1e-6, BRepOffset_Mode.BRepOffset_Skin,
                       False, False, GeomAbs_Intersection, True)
    builder.MakeOffsetShape()
    require(builder.IsDone(), "加厚失败，请检查自交或减小厚度")
    solids = parts(checked(builder.Shape()), TopAbs_SOLID)
    require(len(solids) == 1 and BRepLib.OrientClosedSolid_s(solids[0]), "加厚未得到一个有效闭合实体")
    return checked(solids[0]), gap+max(0, size)


def machine(shape, feature, origin):
    operation = feature["kind"]
    base_volume = volume(shape)
    require(base_volume > 0, "需要封闭实体，请先加厚曲面或缝合成实体")
    require(not TopExp_Explorer(shape, TopAbs_FACE, TopAbs_SOLID).More(),
            "当前几何包含独立面和实体，请分开导入后执行实体运算")
    anchor = feature["anchor"]
    point = vector(anchor["point"])
    normal = vector(anchor["normal"])
    require(abs(dist(normal, (0, 0, 0))-1) < .001, "法向必须为单位向量")
    axis = gp_Dir(*normal)
    if origin is not None and origin[1] and 0 <= anchor["faceIndex"] < len(origin[0]):
        # Translate an anchor picked on the source sheet to its positive
        # skin. A pick on the new underside can share exactly the same
        # coordinates, but its outward normal points in the other direction.
        original = project(origin[0], anchor)
        if original["distance"] < 1e-4 and dist(normal, original["normal"]) < 1e-4:
            point = gp_Pnt(*point).Translated(gp_Vec(axis)*origin[1]).Coord()
    tip = gp_Pnt(*point)
    normal_vec = gp_Vec(axis)
    bb = bounds(shape)
    extent = max(dist(point, bb["min"]), dist(point, bb["max"])) + dist(bb["min"], bb["max"]) + 1
    # Tools start a little outside the material so coplanar caps do not
    # confuse the boolean builder. Blind depth is measured from the anchor.
    if operation == "cut":
        w = scalar(feature["width"], "切口宽度")
        d = scalar(feature["depth"], "切口深度")
        h = scalar(feature["height"], "切除高度")
        x_dir = gp_Dir(1, 0, 0) if abs(axis.X()) < .99 else gp_Dir(0, 1, 0)
        frame = gp_Ax2(tip, axis, x_dir)
        corner = tip.Translated(gp_Vec(frame.XDirection())*(-w/2) +
                                gp_Vec(frame.YDirection())*(-d/2) - normal_vec*h)
        frame.SetLocation(corner)
        tool = BRepPrimAPI_MakeBox(frame, w, d, h + min(.2, min(w, d)*.1)).Shape()
    else:
        radius = scalar(feature["diameter"], "直径") / 2
        if operation == "boss":
            inward = min(.2, radius*.2)
            z, span = -inward, scalar(feature["height"], "凸台高度")+inward
        elif feature.get("through", True):
            z, span = -extent, 2*extent
        else:
            z = -scalar(feature["depth"], "孔深")
            span = -z + min(.2, radius*.2)
        tool = BRepPrimAPI_MakeCylinder(gp_Ax2(tip.Translated(normal_vec*z), axis),
                                       radius, span).Shape()
    fuse = operation == "boss"
    builder = (BRepAlgoAPI_Fuse if fuse else BRepAlgoAPI_Cut)(shape, tool)
    require(builder.IsDone(), "布尔运算失败，请检查交界处")
    out = checked(builder.Shape())
    after = volume(out)
    require(after > 0, "切除后没有保留实体")
    if fuse:
        require(len(parts(out, TopAbs_SOLID)) <= len(parts(shape, TopAbs_SOLID)) and
                after > base_volume + EPS, "凸台未与原实体有效结合")
    else:
        require(after < base_volume - EPS, "切除工具未去除材料，请核对位置、方向与深度")
    return out


def replay(source, features):
    shape = import_shape(source)
    origin = None
    require(isinstance(features, list) and len(features) <= 128, "特征列表无效或过长")
    if not features or features[0]["kind"] != "sew":
        checked(shape)
    for i, feature in enumerate(features):
        try:
            operation = feature["kind"]
            if operation == "sew":
                shape = sew(shape, scalar(feature.get("tolerance", 0.001), "缝合公差", EPS, 1))
            elif operation == "thicken":
                sheet = shape
                shape, offset = thicken(sheet, feature)
                origin = parts(sheet, TopAbs_FACE), offset
            elif operation in ("hole", "boss", "cut"):
                shape = machine(shape, feature, origin)
            else:
                raise ValueError("不支持的建模操作")
        except Exception as e:
            raise ValueError(f"特征 {i+1}（{feature.get('id', '')}）失败：{e}") from e
    return shape


def verify_anchors(source, verify):
    # A trusted geometry ID ties each new attachment to the PREVIOUS shape.
    # Recompute on that same history, before any edits renumber its faces.
    anchors = verify["anchors"]
    require(isinstance(anchors, list) and len(anchors) <= 128, "选点数量无效")
    if not anchors:
        return
    faces = parts(replay(source, verify["features"]), TopAbs_FACE)
    for i, anchor in enumerate(anchors):
        try:
            hit = project(faces, anchor)
            require(hit["distance"] < 1e-4, "锚点不在所选裁剪面上，请重新选点")
            normal = vector(anchor["normal"])
            require(dist(normal, hit["normal"]) < 1e-4, "法向不匹配，请重新选点")
            if "uv" in anchor:
                uv = anchor["uv"]
                require(isinstance(uv, list) and len(uv) == 2 and
                        all(type(v) in (float, int) and isfinite(v) for v in uv), "UV 参数无效")
                # Different UV values may be equivalent at a periodic seam.
                surface = BRepAdaptor_Surface(faces[hit["faceIndex"]])
                require(dist(surface.Value(*uv).Coord(), hit["point"]) < 1e-4,
                        "UV 参数与位置不一致，请重新选点")
        except Exception as exc:
            raise ValueError(f"选点 {i+1} 校验失败：{exc}") from exc


def execute(data):
    if data["action"] == "build" and data.get("verify") is not None:
        verify_anchors(data["source"], data["verify"])
    shape = replay(data["source"], data.get("features", []))
    if data["action"] == "project":
        return project(parts(shape, TopAbs_FACE), data["pick"])
    require(data["action"] == "build", "未知的原生几何操作")
    return build(shape, scalar(data.get("tolerance", 0.05), "网格公差", 0.001, 5), [])



def serve_points(path):
    # OCCT translators may print diagnostics directly to fd 1. Keep those
    # bytes out of the JSON reply stream, including during initial loading.
    output = os.fdopen(os.dup(1), "w", encoding="utf-8", buffering=1)
    os.dup2(2, 1)
    try:
        with open(path, encoding="utf-8") as stream:
            data = json.load(stream)
        faces = parts(replay(data["source"], data["features"]), TopAbs_FACE)
    except Exception as exc:
        print(json.dumps({"error": str(exc)[:600] or "几何载入失败"}), file=output)
        return
    print('{"ready":true}', file=output)
    areas = {}
    for line in sys.stdin:
        try:
            query = json.loads(line)
            result = project(faces, query, areas)
            encoded = json.dumps(result, allow_nan=False, separators=(",", ":"))
        except Exception as exc:
            encoded = json.dumps({"error": str(exc)[:600] or "曲面投影失败"})
        print(encoded, file=output)


if __name__ == "__main__":
    if len(sys.argv) == 3 and sys.argv[1] == "--project-server":
        serve_points(sys.argv[2])
        sys.exit(0)
    try:
        with open(sys.argv[1], encoding="utf-8") as stream:
            result = execute(json.load(stream))
        encoded = json.dumps(result, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
        require(len(encoded.encode("utf-8")) <= MAX_JSON, "预览超过 32 MB，请调高网格公差或拆分文件")
    except Exception as exc:
        encoded = json.dumps({"error": str(exc)[:600] or "几何计算失败"}, ensure_ascii=False)
        Path(sys.argv[2]).write_text(encoded, encoding="utf-8")
        sys.exit(1)
    Path(sys.argv[2]).write_text(encoded, encoding="utf-8")
