"""One isolated OCC worker. Units mm, Z=0 at the top surface of the PCB."""
import json
from math import hypot, pi
import os
import sys


engine, free_root, stepup_root = sys.argv[1:]
cq_mode = engine == "cadquery"
if cq_mode:
    import cadquery as cq
    version = cq.__version__
else:
    sys.path.insert(0, os.path.join(free_root, "lib"))
    import FreeCAD as App
    import Part
    version = ".".join(App.Version()[:3])
    App.newDocument("WonderFeb")

with open("input.json", encoding="utf-8") as f:
    inputs = json.load(f)
board, case = inputs["board"], inputs["enclosure"]
profiles = inputs.get("profiles", {})
w, d, t = board["width"], board["depth"], board["thickness"]
width, depth, height, wall = (case[k] for k in ("width", "depth", "height", "wall"))
stand = case["standoff"]
floor = -t - stand
top = floor + height
gap = inputs["clearance"]
EPS = 1e-6
LID_GAP = .25
issues, meshes, warnings = [], [], []
metrics = {}
mesh_size = 0


def warn(message):
    if message not in warnings:
        warnings.append(message)


def report(code, message, *refs, severity="error"):
    if len(issues) >= 300:
        warn("结果仅列出前 300 项，请先修复已知问题再复查。")
        return
    issues.append(dict(severity=severity, code=code, message=message, refs=list(refs)))


def box(x, y, z, a, b, h, r=0):
    """Box centered in x and y, with optional rounded vertical edges."""
    pos = (x-a/2, y-b/2, z)
    if cq_mode:
        s = cq.Solid.makeBox(a, b, h, pos)
        if r:
            s = s.fillet(r, [e for e in s.Edges() if e.BoundingBox().zlen > h*.9])
    else:
        s = Part.makeBox(a, b, h, App.Vector(*pos))
        if r:
            s = s.makeFillet(r, [e for e in s.Edges if e.BoundBox.ZLength > h*.9])
    return s


def cylinder(x, y, z, radius, h):
    if cq_mode:
        return cq.Solid.makeCylinder(radius, h, (x, y, z))
    return Part.makeCylinder(radius, h, App.Vector(x, y, z))


def subtract(s, tools):
    if not tools:
        return s
    return s.cut(*tools) if cq_mode else s.cut(tuple(tools))


def volume(s):
    return abs(s.Volume() if cq_mode else s.Volume)


def overlap(a, b):
    common = a.intersect(b) if cq_mode else a.common(b)
    # CadQuery Volume() on a touching face can report *area*. A face-only
    # common has zero material overlap, even for a coincident end cap.
    solids = common.Solids() if cq_mode else common.Solids
    return sum(volume(item) for item in solids)


def distance(a, b):
    return a.distance(b) if cq_mode else a.distToShape(b)[0]


def mesh(name, role, s, color, expected=1):
    """Return compact indexed preview only. All tests use the untessellated shape."""
    global mesh_size
    if not s.isValid():
        raise ValueError(name + " 实体拓扑无效，请检查实体边界和重合孔位")
    if role != "copper":
        solids = s.Solids() if cq_mode else s.Solids
        if not solids:
            raise ValueError(name + " 未生成有效实体")
        if len(solids) > expected:
            report("SOLID_SPLIT", name + " 分裂为 " + str(len(solids)) + " 个独立实体")
    flags = inputs.get("nodes",{}).get("board" if role=="pcb" else name,{})
    if flags.get("hidden") or (role=="copper" and inputs.get("nodes",{}).get("board",{}).get("hidden")):
        return
    color = flags.get("color", color)
    vv, ii = s.tessellate(.05, .35) if cq_mode else s.tessellate(.05)
    # Large multi-hole designs can produce many vertices. Keep the full
    # calculation and skip an oversized preview part with an explicit warning.
    if mesh_size + len(vv)*48 + len(ii)*24 > 21*1024*1024:
        warn("三角网格超过预览上限，已省略部分显示。实体检查仍使用完整几何。")
        return
    vertices = [round(v, 5) for point in vv for v in point]
    indices = [int(i) for tri in ii for i in tri]
    mesh_size += len(vv)*48 + len(ii)*24
    meshes.append(dict(name=name, role=role, vertices=vertices, indices=indices, color=color))


def stepup_board():
    """Run the actual StepUp KicadFcad board and copper builders, without GUI features."""
    sys.path.insert(0, stepup_root)
    import kicad_parser as ksu
    # On FreeCAD 1.1 CAM is a namespace package. Its native area algorithm
    # remains available under Path, which older StepUp installations import.
    if not hasattr(ksu.CAM, "Area"):
        import Path
        if hasattr(Path, "Area"):
            ksu.CAM = Path
    k = ksu.KicadFcad(os.path.abspath("board.kicad_pcb"), add_feature=False,
                       hole_size_offset=0, part_path=os.getcwd())
    s = k.makeBoard(thickness=t,holes=not inputs["partialDrills"])
    if s is None:
        raise ValueError("StepUp 未读取到闭合板框")
    bb = s.BoundBox
    if max(abs(bb.XLength-w), abs(bb.YLength-d), abs(bb.ZLength-t)) > .001:
        raise ValueError("StepUp 板框与项目尺寸不一致")
    s.translate(App.Vector(-w/2, d/2, -bb.ZMax))
    if inputs["partialDrills"]:
        # This StepUp build does not drill partial-depth vias. Start with
        # its original outline (including slots) and cut the actual spans.
        s = subtract(s, board_drills())
        warn("StepUp 板框按 WonderFeb 叠层深度在 FreeCAD 中切削钻孔。")
    metrics["StepUp 解析器"] = ksu.__kicad_parser_version__
    metrics["KiCad 封装数"] = len(k.pcb.module)
    metrics["KiCad 线段数"] = len(k.pcb.segment)
    for layer, label, z in inputs["copperPlanes"]:
        k.setLayer(layer)
        copper = k.makeCopper(shape_type="face", holes=True)
        for zone in inputs["filledCopper"]:
            if zone["layer"] != layer:
                continue
            def poly(points):
                wire = Part.makePolygon([App.Vector(x,-y,0) for x,y in points+[points[0]]])
                return Part.Face(wire)
            face = poly(zone["rings"][0])
            voids = [poly(ring) for ring in zone["rings"][1:]]
            voids.extend(Part.Face(Part.Wire([Part.makeCircle(dia/2,App.Vector(x,-y,0))]))
                         for x,y,dia in inputs["holes"])
            voids.extend(Part.Face(Part.Wire([Part.makeCircle(dia/2,App.Vector(x,-y,0))]))
                         for x,y,dia,top,bottom in inputs["partialDrills"]
                         if top-0.02 <= -z <= bottom+0.02)
            face = subtract(face, voids)
            copper = copper.fuse(face) if copper else face
        metrics[label + "铜面积 (mm²)"] = round(copper.Area if copper else 0, 4)
        if copper:
            copper.translate(App.Vector(-w/2, d/2, z))
            mesh(layer, "copper", copper, "#d8a044")
    warn("StepUp 读取本版本生成的 KiCad 板框、钻孔与铜层。铜层为平面预览，不计入装配体积。")
    return s


def curve_wire(edges, z, dx=0., dy=0.):
    # Input points use the ECAD convention. Keep exact analytic edges in
    # the kernel, including quarter-circle endcaps and notched shoulders.
    def pt(xy):
        p = (xy[0]+dx, dy-xy[1], z)
        return p if cq_mode else App.Vector(*p)
    pieces = []
    for item in edges:
        a, b = pt(item["a"]), pt(item["b"])
        if "mid" in item:
            mid = pt(item["mid"])
            edge = cq.Edge.makeThreePointArc(a, mid, b) if cq_mode else Part.Arc(a, mid, b).toShape()
        else:
            edge = cq.Edge.makeLine(a,b) if cq_mode else Part.makeLine(a,b)
        pieces.append(edge)
    return cq.Wire.assembleEdges(pieces) if cq_mode else Part.Wire(pieces)


def wire_prism(wire, amount):
    if cq_mode:
        return cq.Solid.extrudeLinear(wire, [], (0,0,amount))
    return Part.Face(wire).extrude(App.Vector(0,0,amount))


def profile_prism(edges, z, amount):
    return wire_prism(curve_wire(edges, z, -w/2, d/2), amount)


def board_area():
    outline = board.get("outline") or {}
    area = w*d - outline.get("notchWidth",0)*outline.get("notchDepth",0)
    for edge in profiles.get("pcb",[]):
        if "r" in edge:
            area -= (1-pi/4)*edge["r"]**2
    for slot in outline.get("slots",[]):
        a,b = sorted([slot['width'],slot['depth']])
        area -= a*(b-a)+pi*a*a/4
    return area


def board_drills():
    holes = [cylinder(x-w/2, d/2-y, -t-1, dia/2, t+2) for x, y, dia in inputs["holes"]]
    holes.extend(cylinder(x-w/2,d/2-y,-bottom,dia/2,bottom-top) for x,y,dia,top,bottom in inputs["partialDrills"])
    return holes


def make_board():
    if engine == "stepup":
        return stepup_board()
    holes = board_drills()
    holes.extend(profile_prism(edges,-t-1,t+2) for edges in profiles.get("slots",[]))
    blank = profile_prism(profiles["pcb"],-t,t) if "pcb" in profiles else box(0,0,-t,w,d,t)
    return subtract(blank, holes)


def make_case():
    skirt = min(height, 2*wall)
    g = wall + LID_GAP
    if "base" in profiles:
        body = subtract(profile_prism(profiles["base"],floor-wall,wall+height),
                        [profile_prism(profiles["inner"],floor,height+1)])
        lid = subtract(profile_prism(profiles["lid"],top-skirt,wall+skirt),
                       [profile_prism(profiles["capInner"],top-skirt-1,skirt+1)])
        metrics["内腔轮廓"] = "随板框"
    else:
        body = subtract(box(0, 0, floor-wall, width+2*wall, depth+2*wall, wall+height, wall),
                        [box(0, 0, floor, width, depth, height+1)])
        lid = subtract(box(0, 0, top-skirt, width+2*(g+wall), depth+2*(g+wall),
                           wall+skirt, g+wall),
                       [box(0, 0, top-skirt-1, width+2*g, depth+2*g, skirt+1, g)])
    posts = inputs["layout"]["posts"]
    for ref in inputs["layout"]["skipped"]:
        report("SKIPPED_POST", ref+" 支柱与外壁或相邻支柱冲突，无法生成", ref)
    if stand > 0 and not posts:
        report("NO_POSTS", "未找到可用的安装孔，请确认板底的固定方式", severity="warning")
    if posts:
        pillars = [cylinder(p['x'], p['y'], floor, p['radius'], stand) for p in posts]
        bores = [cylinder(p['x'], p['y'], floor-wall-1, p['boreRadius'], wall+stand+2) for p in posts]
        body = body.fuse(*pillars) if cq_mode else body.fuse(tuple(pillars))
        body = subtract(body, bores)

    metrics["支柱数"] = len(posts)
    metrics["开窗数"] = len(case.get("cutouts", []))
    for i, opening in enumerate(case.get("cutouts", []), start=1):
        side = opening["side"]
        a, b, x, z = (opening[k] for k in ("width", "height", "offset", "z"))
        reach = 2*wall + LID_GAP + 1
        if side == "lid":
            if abs(x)+a/2 > width/2+EPS or abs(z)+b/2 > depth/2+EPS:
                report("CUTOUT_OUTSIDE", f"上盖开窗 {i} 超出内腔投影，请调整位置或尺寸", severity="warning")
            cutter = box(x, -z, top-1, a, b, wall+2)
            old = volume(lid)
            lid = subtract(lid, [cutter])
            removed = old - volume(lid)
        else:
            left_right = side in ("left", "right")
            along, across = (depth, width) if left_right else (width, depth)
            if abs(x)+a/2 > along/2+EPS or z-b/2 < -EPS or z+b/2 > height+EPS:
                report("CUTOUT_OUTSIDE", f"侧面开窗 {i} 超出内壁，请核对开口边缘", severity="warning")
            sign = -1 if side in ("left", "front") else 1
            center = sign*(across/2+reach/2-.01)
            # A single subtractive tool reaches both the shell and the lid skirt.
            cutter = (box(center, -x, floor+z-b/2, reach, a, b) if left_right else
                      box(x, center, floor+z-b/2, a, reach, b))
            old = volume(body)+volume(lid)
            body = subtract(body, [cutter])
            lid = subtract(lid, [cutter])
            removed = old-volume(body)-volume(lid)
        if removed < EPS:
            report("CUTOUT_EMPTY", f"开窗 {i} 未切除任何材料，请检查位置或重叠")
    return body, lid


def shifted(shape, vector):
    if cq_mode:
        return shape.translate(vector)
    result = shape.copy()
    result.translate(App.Vector(*vector))
    return result


def placed(shape, rec):
    rotation = -rec['rotation']
    if rotation:
        if cq_mode:
            shape = shape.rotate((0,0,0), (0,0,1), rotation)
        else:
            shape.rotate(App.Vector(), App.Vector(0,0,1), rotation)
    return shifted(shape, (rec['x']-w/2,d/2-rec['y'],rec['z']))


def bb6(s):
    b = s.BoundingBox() if cq_mode else s.BoundBox
    if cq_mode:
        return (b.xmin,b.ymin,b.zmin,b.xmax,b.ymax,b.zmax)
    return (b.XMin,b.YMin,b.ZMin,b.XMax,b.YMax,b.ZMax)


def loft_wire(a, b, ruled=False):
    if cq_mode:
        return cq.Solid.makeLoft([a,b],ruled)
    return Part.makeLoft([a,b],True,ruled)


def revolved(sketch, f):
    if f.get("axis","z") != "z":
        raise ValueError("仅支持沿 Z 轴旋转")
    if sketch["kind"]=="rect" and not sketch.get("radius"):
        rad,h = f.get('diameter',2*sketch['width'])/2, f.get('height',sketch['depth'])
        values = [(0,0),(rad,0),(rad,h),(0,h)]
    elif sketch["kind"]=="polygon" and all(pt[0]>=0 for pt in sketch["points"]):
        values = sketch["points"]
    else:
        raise ValueError("旋转截面应为矩形或非负半径的多边形")
    points = [(x,0,z) for x,z in values]
    if cq_mode:
        wire = cq.Wire.makePolygon(points,close=True)
        return cq.Solid.revolve(wire,[],f['angle'],(0,0,0),(0,0,1))
    wire = Part.makePolygon([App.Vector(*v) for v in (points+[points[0]])])
    return Part.Face(wire).revolve(App.Vector(),App.Vector(0,0,1),f['angle'])


def swept(section, f):
    pts = [(x,-y,z) for x,y,z in f['path']]
    if any(pts[0]) or pts[1][0] or pts[1][1] or pts[1][2]<=0:
        raise ValueError("扫掠路径需从原点沿 +Z 起步")
    if cq_mode:
        path = cq.Wire.makePolygon(pts)
        return cq.Solid.sweep(section,[],path,transitionMode="right")
    spine = Part.makePolygon([App.Vector(*v) for v in pts])
    return spine.makePipeShell([section],True,False,1)


def machine(part, others, consumed):
    section = curve_wire(part['edges'],0)
    sketch = part["sketch"]
    world = False
    shape, h = None, None
    copies = []
    for index, f in enumerate(part['features']):
        kind = f['kind']
        if kind in ('array','mirror','boolean'):
            if not world:
                shape = placed(shape,part)
                world = True
            if copies:
                raise ValueError("不能对阵列或镜像副本追加操作")
        elif world:
            raise ValueError("局部特征不能放在世界坐标操作之后")
        if kind=='extrude':
            h = f['height']
            shape = wire_prism(section,h)
        elif kind=='loft':
            h = f['height']
            shape = loft_wire(section,curve_wire(f['edges'],h,f.get('x',0),-f.get('y',0)))
        elif kind=='sweep':
            shape = swept(section,f)
        elif kind=='revolve':
            shape = revolved(sketch,f)
            if sketch['kind']=='rect':
                h = f.get('height',sketch['depth'])
        elif kind in ('cut','hole'):
            if not h:
                raise ValueError("切除特征需要平顶实体")
            amount = f.get('height', h)
            z = h-amount-(.01 if amount>=h else 0)
            tool = (cylinder(f['x'],-f['y'],z,f['diameter']/2,h-z+.01) if kind=='hole' else
                    wire_prism(curve_wire(f['edges'],z,f['x'],-f['y']),h-z+.01))
            original = volume(shape)
            shape = subtract(shape,[tool])
            if abs(volume(shape)-original) < EPS:
                raise ValueError("切除没有接触材料")
        elif kind in ('fillet','chamfer'):
            if not h or sketch['kind']=='circle' or sketch.get('radius'):
                raise ValueError("需要直角截面的竖直棱边")
            edges = []
            for edge in (shape.Edges() if cq_mode else shape.Edges):
                x,y,z,X,Y,Z = bb6(edge)
                if Z-z<h-EPS or X-x>EPS or Y-y>EPS:
                    continue
                if any(abs(a['a'][0]-x)<EPS and abs(a['a'][1]+y)<EPS for a in part['edges']):
                    edges.append(edge)
            if not edges:
                raise ValueError("没有可用的垂直棱边")
            if kind=='fillet':
                shape = shape.fillet(f['radius'],edges) if cq_mode else shape.makeFillet(f['radius'],edges)
            else:
                shape = shape.chamfer(f['distance'],None,edges) if cq_mode else shape.makeChamfer(f['distance'],edges)
        elif kind=='shell':
            if not h:
                raise ValueError("抽壳需要平顶实体")
            faces = [face for face in (shape.Faces() if cq_mode else shape.Faces)
                     if abs(bb6(face)[2]-h)<EPS and abs(bb6(face)[5]-h)<EPS]
            if len(faces)!=1:
                raise ValueError("抽壳需要唯一的顶面")
            shape = (shape.hollow(faces,-f['thickness']) if cq_mode else
                     shape.makeThickness(faces,-f['thickness'],.0001))
        elif kind=='draft':
            if index!=1 or sketch['kind']!='rect' or sketch.get('radius') or not h:
                raise ValueError("拔模仅支持单次直角矩形拉伸")
            from math import tan, radians
            shrink = h*tan(radians(f['angle']))
            a,b = sketch['width']/2-shrink,sketch['depth']/2-shrink
            if min(a,b)<=EPS:
                raise ValueError("拔模角过大")
            pts = [(-a,-b),(a,-b),(a,b),(-a,b)]
            upper = curve_wire([dict(a=pt,b=pts[(j+1)%4]) for j,pt in enumerate(pts)],h)
            shape = loft_wire(section,upper,True)
        elif kind=='array':
            copies = [shifted(shape,(f['dx']*i,-f['dy']*i,f['dz']*i)) for i in range(1,f['count'])]
        elif kind=='mirror':
            normal = dict(x=(1,0,0),y=(0,1,0),z=(0,0,1))[f['axis']]
            copies = [(shape.mirror(normal) if cq_mode else shape.mirror(App.Vector(),App.Vector(*normal)))]
        elif kind=='boolean':
            target=f['target']
            if target in consumed or len(others[target])!=1:
                raise ValueError("布尔工具已使用或包含多个实体")
            other = others[target][0]
            mode = f["mode"]
            if mode=="subtract":
                shape=subtract(shape,[other])
            elif mode=="union":
                shape=shape.fuse(other)
            else:
                shape=shape.intersect(other) if cq_mode else shape.common(other)
            consumed.add(target)
        else:
            raise ValueError("本引擎不支持 "+kind+"，请在 SolidCraft 中核对")
        if not shape.isValid() or volume(shape)<EPS:
            raise ValueError("几何无效或材料被全部切除")
    return [shape if world else placed(shape,part)]+copies


def add_parts(pcb, case_parts, components):
    records = {p['id']:p for p in inputs.get('parts',[])}
    if not records:
        return
    built,consumed = {},set()
    def build(key):
        if key in built:
            return
        part=records[key]
        for f in part['features']:
            if f['kind']=='boolean':
                build(f['target'])
        try:
            built[key]=machine(part,built,consumed)
        except Exception as e:
            report('CAD_FEATURE_UNRESOLVED',key+' 未纳入实体复核 · '+str(e)[:180],key)
            built[key]=[]
    for key in records:
        build(key)
    palette={'Aluminum':'#a0abb8','Brass':'#cea247','ABS':'#92a8c0','PA':'#99b4be','Silicone':'#a694b7','Steel':'#8092a5'}
    checks = [('board',pcb)]+[(('base' if label=="底壳" else 'lid'),s) for label,s in case_parts]
    checks.extend((c[0],c[-1]) for c in components)
    checks = [(ref,s,bb6(s)) for ref,s in checks]
    count = 0
    total = 0.
    hits = 0
    for key,shapes in built.items():
        if key in consumed or not shapes:
            continue
        part=records[key]
        if not part.get('hidden'):
            shape=(shapes[0] if len(shapes)==1 else
                   cq.Compound.makeCompound(shapes) if cq_mode else Part.makeCompound(shapes))
            mesh(key,'component',shape,part.get('color') or palette.get(part['material'],'#91a6ba'),len(shapes))
        for s in shapes:
            count += 1
            limits = bb6(s)
            for ref,other,bb in checks:
                separation = max(max(limits[i]-bb[i+3],bb[i]-limits[i+3]) for i in range(3))
                if separation>gap+EPS:
                    continue
                v=overlap(s,other) if separation<=EPS else 0
                if v>EPS:
                    hits += 1
                    total += v
                    report('CAD_PART_CLASH',f"{key} 与 {ref} 实体干涉 {v:.5g} mm³",key,ref)
                elif gap>0:
                    delta = distance(s,other)
                    if delta < gap-EPS:
                        report('CAD_PART_GAP',f"{key} 至 {ref} 间隙 {delta:.4g} mm，低于 {gap:g} mm",key,ref)
            checks.append((key,s,limits))
    metrics['附加实体数'] = count
    metrics['附加零件干涉数'] = hits
    metrics['附加零件相交体积之和 (mm³)'] = round(total,6)


def check_assembly(pcb, base, lid):
    case_parts = [("底壳", base), ("上盖", lid)] if base else []
    if base:
        if width < w-EPS or depth < d-EPS:
            report("CAD_BOARD_FIT", "板框超出内腔，请核对外形尺寸")
        if top < -EPS:
            report("CAD_BOARD_HEIGHT", "PCB 顶面超过上盖内表面")
        for label, shell in case_parts:
            v = overlap(shell, pcb)
            if v > EPS:
                report("CAD_BOARD_CLASH", f"PCB 与{label}干涉 {v:.5g} mm³")
        v = overlap(base, lid)
        if v > EPS:
            report("CAD_SHELL_CLASH", f"底壳与上盖干涉 {v:.5g} mm³")

    bodies = []
    min_gap = closest = None
    total_clash = 0.
    colors = {"C":"#ce8644","R":"#374452","HEADER":"#bf9432","USB":"#b2bec5",
              "DISPLAY":"#1e3d55","SW":"#788895","LED":"#71b956"}
    for c in inputs["components"]:
        if c["kind"] in ("HOLE", "VIA"):
            continue
        ref = c["ref"]
        if c["h"] <= 0:
            report("CAD_NO_HEIGHT", f"{ref} 的高度为 0，未纳入实体检查", ref, severity="warning")
            continue
        x, y = c["x"]-w/2, d/2-c["y"]
        a, b = (c["w"], c["d"]) if c["rotation"]%180 == 0 else (c["d"], c["w"])
        s = box(x, y, 0, a, b, c["h"])
        mesh(ref, "component", s, colors.get(c["kind"], "#455061"))
        if abs(x) - a/2 >= w/2 or abs(y) - b/2 >= d/2 or ("pcb" in profiles and distance(s,pcb)>EPS):
            report("CAD_OFF_BOARD", f"{ref} 整体位于板框外", ref)
        # Axis-aligned broad phase, then exact BRep common volumes for candidates.
        for other, xx, yy, aa, bb, oo in bodies:
            dx, dy = abs(x-xx)-(a+aa)/2, abs(y-yy)-(b+bb)/2
            if dx > gap+EPS or dy > gap+EPS:
                continue
            if dx < -EPS and dy < -EPS:
                v = overlap(s, oo)
                if v > EPS:
                    report("CAD_BODY_CLASH", f"{ref} 与 {other} 干涉 {v:.5g} mm³", ref, other)
                    total_clash += v
                    continue
            if gap > 0 and hypot(max(0,dx),max(0,dy)) < gap-EPS:
                measured = distance(s, oo)
                if measured < gap-EPS:
                    report("CAD_BODY_GAP", f"{ref} 与 {other} 的间隙为 {measured:.4g} mm，低于 {gap:g} mm", ref, other)
        bodies.append((ref, x, y, a, b, s))
        for label, shell in case_parts:
            required = max(gap, case["margin"]) if label == "上盖" else gap
            v = overlap(s, shell)
            total_clash += v
            measured = 0 if v > EPS else distance(s, shell)
            if min_gap is None or measured < min_gap:
                min_gap, closest = measured, ref+" · "+label
            if v > EPS:
                report("CAD_CASE_CLASH", f"{ref} 与{label}干涉 {v:.5g} mm³", ref)
            elif measured < required-EPS:
                report("CAD_CASE_GAP", f"{ref} 到{label}的最近距离为 {measured:.4g} mm，低于 {required:g} mm", ref)
    add_parts(pcb,case_parts,bodies)
    metrics["元件实体数"] = len(bodies)
    metrics["元件相交体积之和 (mm³)"] = round(total_clash, 6)
    if min_gap is not None:
        metrics["元件至外壳最小间隙 (mm)"] = round(min_gap, 5)
        metrics["最近对象"] = closest


def main():
    metrics["CadQuery" if cq_mode else "FreeCAD"] = version
    pcb = make_board()
    mesh("pcb", "pcb", pcb, "#20745c")
    metrics["PCB 体积 (mm³)"] = round(volume(pcb), 5)
    metrics["钻孔数"] = len(inputs["holes"]) + len(inputs["partialDrills"])
    # A missing, partly off-board or overlapping drill leaves excess material
    # compared with the nominal board profile and disjoint full drills.
    metrics["通槽数"] = len(profiles.get("slots",[]))
    nominal = (board_area() - sum(pi*(dia/2)**2 for x, y, dia in inputs["holes"]))*t - sum(pi*(dia/2)**2*(bottom-top) for x,y,dia,top,bottom in inputs["partialDrills"])
    delta = volume(pcb) - nominal
    if abs(delta) > max(.001, nominal*1e-6):
        report("CAD_DRILL_VOLUME", f"孔位理论体积与实体相差 {abs(delta):.5g} mm³，请核对重叠、越界或缺失的钻孔")
    base = lid = None
    if case["enabled"]:
        base, lid = make_case()
        mesh("base", "base", base, "#7c9caf")
        mesh("lid", "lid", lid, "#afcede")
        metrics["底壳体积 (mm³)"] = round(volume(base), 5)
        metrics["上盖体积 (mm³)"] = round(volume(lid), 5)
    check_assembly(pcb, base, lid)
    warn("壳体和板框按实体检查。元件按封装本体尺寸建模，未计引脚、线缆、螺钉与制造公差。")
    name = {"freecad":"FreeCAD","cadquery":"CadQuery","stepup":"KiCad StepUp"}[engine]
    suffix = f"发现 {len(issues)} 项待核对问题" if issues else "未检出几何冲突"
    report_data = dict(summary=f"{name} 实体检查完成，{suffix}", metrics=metrics, issues=issues,
                       warnings=warnings, meshes=meshes)
    with open("solid.json", "w", encoding="utf-8") as f:
        json.dump(report_data, f, separators=(",", ":"), allow_nan=False, ensure_ascii=False)


if __name__ == "__main__":
    main()
