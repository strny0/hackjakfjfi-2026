#!/usr/bin/env python3
"""Plain TCP relay so LAN devices can reach a server running inside WSL (NAT mode).

WSL 2 in NAT mode is reachable from Windows but not from the LAN. The usual fix
is `netsh interface portproxy` plus a firewall rule, which needs admin. This
script does the same job without admin: run it on Windows with a Python that
already has an inbound firewall allow rule. It relays bytes unchanged
(TLS passes through end to end) from --listen to the WSL server.

Standard library only. Stop with Ctrl+C.

Example (PowerShell, on Windows):
    python winrelay.py --port 8443            # target = WSL's eth0 IP (asks `wsl ip addr`)
    python winrelay.py --port 8443 --target 172.20.227.93:8443
"""
import argparse
import asyncio
import subprocess


def wsl_ip(distro: str | None) -> str:
    cmd = ["wsl"] + (["-d", distro] if distro else []) + ["--", "ip", "-4", "-o", "addr", "show", "eth0"]
    out = subprocess.run(cmd, capture_output=True, text=True, check=True).stdout.split()
    if "inet" not in out:
        raise SystemExit("could not find the WSL IP; pass --target")
    return out[out.index("inet") + 1].split("/")[0]


async def pipe(reader: asyncio.StreamReader, writer: asyncio.StreamWriter):
    try:
        while data := await reader.read(1 << 16):
            writer.write(data)
            await writer.drain()
    except (ConnectionError, OSError):
        pass
    finally:
        try:
            writer.close()
        except Exception:
            pass


async def main_async(listen: str, port: int, host: str, tport: int):
    async def handle(cr, cw):
        try:
            sr, sw = await asyncio.open_connection(host, tport)
        except OSError as e:
            print(f"[relay] cannot reach {host}:{tport}: {e}", flush=True)
            cw.close()
            return
        await asyncio.gather(pipe(cr, sw), pipe(sr, cw))

    server = await asyncio.start_server(handle, listen, port)
    print(f"[relay] {listen}:{port} -> {host}:{tport}", flush=True)
    async with server:
        await server.serve_forever()


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--listen", default="0.0.0.0", help="address to listen on (Windows side)")
    ap.add_argument("--port", type=int, default=8443, help="port to listen on")
    ap.add_argument("--target", help="host:port of the WSL server (default: <WSL IP>:--port)")
    ap.add_argument("--distro", help="WSL distro for the IP lookup")
    args = ap.parse_args()
    if args.target:
        host, _, tp = args.target.rpartition(":")
        tport = int(tp)
    else:
        host, tport = wsl_ip(args.distro), args.port
    try:
        asyncio.run(main_async(args.listen, args.port, host, tport))
    except KeyboardInterrupt:
        pass
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
