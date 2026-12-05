"""Command line entry point: python -m hotspots {run,synth,serve,pack}."""
import argparse


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="hotspots", description=__doc__)
    sub = p.add_subparsers(dest="cmd", required=True)
    for name, helptext in [("run", "analyse a survey and write results"),
                           ("synth", "generate a synthetic survey"),
                           ("serve", "serve the AR web app")]:
        sp = sub.add_parser(name, help=helptext)
        sp.add_argument("--config", default="config.yaml")
        if name == "run":
            sp.add_argument("--input", default=None,
                            help="CSV, directory or zip (relative to the current directory)")
            sp.add_argument("--out", default=None,
                            help="output directory (relative to the current directory)")
        if name == "serve":
            sp.add_argument("--port", type=int, default=8443)
            sp.add_argument("--results", default=None,
                            help="results directory (default: config out_dir)")
            sp.add_argument("--http", action="store_true",
                            help="plain HTTP instead of self-signed HTTPS")
            sp.add_argument("--host", default="0.0.0.0",
                            help="bind address (127.0.0.1 behind a reverse proxy)")
            sp.add_argument("--logs", default=None,
                            help="session logs directory (default: task4/logs)")
            sp.add_argument("--sessions", default=None,
                            help="dig sessions directory (default: 'sessions' next to the logs)")
            sp.add_argument("--sites", default=None,
                            help="uploaded sites directory (default: 'sites' next to the sessions)")
            sp.add_argument("--no-run", action="store_true",
                            help="disable POST /api/run (public deployment)")
            sp.add_argument("--public-host", action="append", default=[],
                            help="extra host/IP clients use (e.g. the Windows LAN IP when "
                                 "serving from WSL behind a port relay); goes in the cert "
                                 "and the printed URL. Repeatable. Also turns public mode on: no /docs, "
                                 "log-token routes closed while HOTSPOTS_LOG_TOKEN is unset.")
    sp_pack = sub.add_parser("pack", help="zip a results directory for the viewer's Open zip")
    sp_pack.add_argument("--out", required=True,
                         help="results directory containing manifest.json")
    sp_pack.add_argument("--zip", default=None, metavar="FILE",
                         help="output zip path (default: <out>.zip)")
    return p


def main(argv=None) -> None:
    args = build_parser().parse_args(argv)
    if args.cmd == "serve":
        _serve(args)
        return
    if args.cmd == "run":
        _run(args)
        return
    if args.cmd == "synth":
        _synth(args)
        return
    if args.cmd == "pack":
        _pack(args)
        return
    raise SystemExit("not implemented")


def _synth(args) -> None:
    import dataclasses
    from pathlib import Path

    from .config import load_config
    from .io.survey import load_survey, resolve_input
    from .analysis.synth import generate

    cfg = load_config(args.config)
    sy = cfg.synth
    if "source_input" not in sy or not sy.get("sources"):
        raise SystemExit("config has no synth.source_input / synth.sources")
    src_cfg = dataclasses.replace(
        cfg, input=(cfg.base_dir / sy["source_input"]).resolve(),
        name=sy.get("source_name", "hackathon"))
    csv, _ = resolve_input(src_cfg)
    out = cfg.base_dir / sy.get("out_dir", "data/ntk")
    readme = next(iter(sorted(csv.parent.glob("readme*.txt"))), None)
    zpath = generate(load_survey(csv), out, sy.get("center_lat", 50.10395),
                     sy.get("center_lon", 14.39030), sy["sources"], sy.get("seed", 0),
                     cfg=cfg, readme_text=readme.read_text() if readme else None)
    print(f"Wrote {zpath}")


def _run(args) -> None:
    import logging
    import os

    from . import pipeline
    from .config import load_config

    logging.basicConfig(level=logging.INFO, format="%(message)s")
    overrides = {}
    # CLI paths are relative to the current directory, not to the config file
    if args.input:
        overrides["input"] = os.path.abspath(args.input)
    if args.out:
        overrides["out_dir"] = os.path.abspath(args.out)
    manifest = pipeline.run(load_config(args.config, overrides))
    print(f"Wrote {manifest}")


def _pack(args) -> None:
    import os

    from .report.export_app import pack_results

    zpath = pack_results(os.path.abspath(args.out),
                         os.path.abspath(args.zip) if args.zip else None)
    print(f"Wrote {zpath}")


def _serve(args) -> None:
    from pathlib import Path

    import uvicorn

    from .server.certs import ensure_cert, lan_ips
    from .config import load_config
    from .server.app import TASK_DIR, create_app

    cfg = load_config(args.config)
    results = Path(args.results) if args.results else cfg.out_dir
    app = create_app(cfg, results, TASK_DIR / "web", allow_run=not args.no_run,
                     logs_dir=Path(args.logs) if args.logs else None,
                     sessions_dir=Path(args.sessions) if args.sessions else None,
                     sites_dir=Path(args.sites) if args.sites else None,
                     public=bool(args.public_host))
    # LAN addresses and the QR code only make sense when listening on all interfaces.
    lan = args.host == "0.0.0.0"
    if lan:
        ips = list(dict.fromkeys([*args.public_host, *lan_ips()]))
        if not ips:
            print("WARNING: no LAN address found - tablet can't connect; check Wi-Fi")
        shown = ips[0] if ips else "localhost"
    else:
        ips = list(dict.fromkeys([*args.public_host, args.host]))
        shown = args.host
    scheme = "http" if args.http else "https"
    url = f"{scheme}://{shown}:{args.port}/"
    kw = {}
    if not args.http:
        cert, key = ensure_cert(TASK_DIR / ".certs", ["localhost", "127.0.0.1", *ips])
        kw = {"ssl_certfile": str(cert), "ssl_keyfile": str(key)}
    print(f"Serving {url}  (results: {results})")
    if lan:
        import qrcode
        qr = qrcode.QRCode(border=1)
        qr.add_data(url)
        qr.print_ascii(invert=True)
    uvicorn.run(app, host=args.host, port=args.port, **kw)


if __name__ == "__main__":
    main()
