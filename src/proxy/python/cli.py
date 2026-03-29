import sys
from .constants import DEFAULT_CONFIG_PATH


def parse_args(argv=None):
    if argv is None:
        argv = sys.argv
    args = {
        "mode": "observe",  # observe | learn | inject
        "port": 8888,
        "config": str(DEFAULT_CONFIG_PATH),
    }
    i = 1
    while i < len(argv):
        arg = argv[i]
        if arg == "--learn":
            args["mode"] = "learn"
        elif arg == "--inject":
            args["mode"] = "inject"
        elif arg == "--observe":
            args["mode"] = "observe"
        elif arg == "--port":
            i += 1
            if i < len(argv):
                args["port"] = int(argv[i])
        elif arg == "--config":
            i += 1
            if i < len(argv):
                args["config"] = argv[i]
        i += 1
    return args


ARGS = parse_args()
