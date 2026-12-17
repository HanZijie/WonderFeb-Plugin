"""Import the exact modules used by the isolated workers. Do not open a user document."""
import json
import os
import runpy
import sys

target, root, stepup = sys.argv[1:]
if target == 'cadquery':
    import cadquery
    version = cadquery.__version__
elif target == 'ocp':
    # Loading the worker without its __main__ block exercises all named bindings.
    runpy.run_path(os.path.join(os.path.dirname(__file__), 'native_geometry.py'))
    import OCP
    version = getattr(OCP, '__version__', 'OCP')
else:
    sys.path.insert(0, os.path.join(root, 'lib'))
    import FreeCAD
    import Part
    version = '.'.join(FreeCAD.Version()[:3])
    if target == 'stepup':
        sys.path.insert(0, stepup)
        import kicad_parser
        if not hasattr(kicad_parser, 'KicadFcad'):
            raise ImportError('StepUp KicadFcad')
        version = kicad_parser.__kicad_parser_version__
print('WF_PROBE=' + json.dumps(str(version)), flush=True)
