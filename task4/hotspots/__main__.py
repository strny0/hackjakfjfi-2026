"""Command line entry point: python -m hotspots {run,synth,serve}."""
import argparse


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="hotspots", description=__doc__)
    sub = p.add_subparsers(dest="cmd", required=True)
    for name, helptext in [("run", "analyse a survey and write results"),
                           ("synth", "generate a synthetic survey"),
                           ("serve", "serve the AR web app")]:
        sp = sub.add_parser(name, help=helptext)
        sp.add_argument("--config", default="config.yaml")
    return p


def main(argv=None) -> None:
    args = build_parser().parse_args(argv)
    raise SystemExit("not implemented")


if __name__ == "__main__":
    main()
