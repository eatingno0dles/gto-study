#!/usr/bin/env python3
"""Solve one preflop configuration with GTOpen and export it for gto-study.

Steps (all logged to stdout and to <out>/<id>.solve.json):
  1. start GTOpen's local server (gto-server) from the pinned checkout
  2. POST /api/preflop/estimate, then /api/preflop/spot with the config's "game"
  3. POST /api/preflop/solve, poll GET /api/preflop/status until it stops
  4. POST /api/preflop/save, stop the server
  5. run the gtostudy_dump example on the save (strategies, ranges, per-action EVs)
  6. export.py -> public JSON (version 1), validate.py, summarize.py

Python 3 standard library only.

Usage:
  python3 engine/preflop/run.py --config engine/preflop/configs/6max-100bb-nl.json \
      --gtopen /path/to/GTOpen --out out [--iterations N] [--target-gap G] [--timeout-min M]
"""
import argparse
import datetime as dt
import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))


def log(*a):
    print(f"[{dt.datetime.now().strftime('%H:%M:%S')}]", *a, flush=True)


class Api:
    def __init__(self, base):
        self.base = base

    def call(self, method, path, body=None, timeout=3600):
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(self.base + path, data=data, method=method,
                                     headers={"Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r:
                raw = r.read()
                return json.loads(raw) if raw else None
        except urllib.error.HTTPError as e:
            raise SystemExit(f"{method} {path} -> HTTP {e.code}: {e.read().decode()[:2000]}")


def vm_hwm_mb(pid):
    """Peak resident memory of a live Linux process (MB), or None elsewhere."""
    try:
        with open(f"/proc/{pid}/status") as f:
            for line in f:
                if line.startswith("VmHWM:"):
                    return int(line.split()[1]) / 1024
    except OSError:
        return None
    return None


def gtopen_commit(gtopen):
    try:
        return subprocess.check_output(["git", "-C", gtopen, "rev-parse", "HEAD"], text=True).strip()
    except Exception:
        with open(os.path.join(HERE, "GTOPEN_COMMIT")) as f:
            return f.read().strip()


def machine_info():
    info = {"platform": sys.platform, "cpus": os.cpu_count()}
    try:
        out = subprocess.check_output(["lscpu"], text=True)
        for line in out.splitlines():
            k, _, v = line.partition(":")
            if k.strip() in ("Model name", "Thread(s) per core", "Core(s) per socket", "Socket(s)"):
                info[k.strip()] = v.strip()
    except Exception:
        pass
    try:
        with open("/proc/meminfo") as f:
            info["mem_total_mb"] = int(f.readline().split()[1]) // 1024
    except OSError:
        pass
    return info


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--config", required=True)
    ap.add_argument("--gtopen", required=True, help="pinned GTOpen checkout with target/release built")
    ap.add_argument("--out", required=True)
    ap.add_argument("--port", type=int, default=3737)
    ap.add_argument("--iterations", type=int, help="override solve.iterations")
    ap.add_argument("--target-gap", type=float, help="override solve.target_gap (bb)")
    ap.add_argument("--timeout-min", type=float, default=290, help="stop the solve after this long")
    ap.add_argument("--threads", type=int, help="SOLVER_THREADS for the server (default: GTOpen's choice)")
    ap.add_argument("--estimate-only", action="store_true", help="print the tree size and exit")
    ap.add_argument("--resume", help="continue a GTOpen save (.gtop) of this config instead of building afresh")
    ap.add_argument("--resume-meta", help="the earlier stage's <id>.solve.json, to carry its history forward")
    args = ap.parse_args()

    cfg = json.load(open(args.config))
    cid = cfg["id"]
    gtopen = os.path.abspath(args.gtopen)
    out = os.path.abspath(args.out)
    os.makedirs(out, exist_ok=True)
    solve = dict(cfg.get("solve", {}))
    if args.iterations:
        solve["iterations"] = args.iterations
    if args.target_gap is not None:
        solve["target_gap"] = args.target_gap
    meta = {"id": cid, "config_file": os.path.relpath(os.path.abspath(args.config), os.path.dirname(os.path.dirname(HERE))),
            "gtopen_commit": gtopen_commit(gtopen), "machine": machine_info(),
            "solve_request": solve, "started_at": dt.datetime.now(dt.timezone.utc).isoformat()}
    log("machine", json.dumps(meta["machine"]))

    env = dict(os.environ, PORT=str(args.port), GTOPEN_HOST="127.0.0.1")
    if args.threads:
        env["SOLVER_THREADS"] = str(args.threads)
        meta["solver_threads"] = args.threads
    server_log = open(os.path.join(out, f"{cid}.server.log"), "w")
    server = subprocess.Popen([os.path.join(gtopen, "target", "release", "gto-server")], cwd=gtopen,
                              env=env, stdout=server_log, stderr=subprocess.STDOUT)
    api = Api(f"http://127.0.0.1:{args.port}")
    try:
        for _ in range(120):
            try:
                api.call("GET", "/api/version", timeout=5)
                break
            except (OSError, SystemExit):
                if server.poll() is not None:
                    raise SystemExit("gto-server exited; see the server log")
                time.sleep(1)
        else:
            raise SystemExit("gto-server did not start")
        meta["gtopen_version"] = api.call("GET", "/api/version")
        log("GTOpen", json.dumps(meta["gtopen_version"]))

        est = api.call("POST", "/api/preflop/estimate", cfg["game"])
        meta["estimate"] = est
        log("estimate", json.dumps(est))
        if args.estimate_only:
            return
        model = cfg.get("build", {}).get("multiway_model")
        t0 = time.time()
        prior = json.load(open(args.resume_meta)) if args.resume_meta else {}
        if args.resume:
            import shutil
            os.makedirs(os.path.join(gtopen, "saves", "preflop"), exist_ok=True)
            shutil.copyfile(args.resume, os.path.join(gtopen, "saves", "preflop", f"{cid}.gtop"))
            built = api.call("POST", "/api/preflop/load", {"name": cid})
            meta["resumed_from_iteration"] = built.get("iteration")
            log("resumed at iteration", built.get("iteration"))
        else:
            built = api.call("POST", "/api/preflop/spot" + (f"?multiway_model={model}" if model else ""),
                             cfg["game"])
        meta["build"] = built
        meta["build_seconds"] = round(time.time() - t0, 1)
        log("built", json.dumps(built), f"in {meta['build_seconds']}s")
        status = api.call("GET", "/api/preflop/status")
        meta["realization_note"] = status.get("realization_note")
        meta["gpu_note"] = status.get("gpu_note")

        t0 = time.time()
        api.call("POST", "/api/preflop/solve", solve)
        history, last, stopped_by_us = [], None, False
        while True:
            time.sleep(5)
            st = api.call("GET", "/api/preflop/status")
            acc = st.get("accuracy_iteration")
            if acc is not None and acc != last:
                last = acc
                point = {"seconds": round(time.time() - t0, 1), "iteration": acc,
                         "gap_total": st.get("gap_total"), "gaps": st.get("gaps"),
                         "rss_peak_mb": vm_hwm_mb(server.pid)}
                history.append(point)
                log(f"iter {acc:5d}  gap {st.get('gap_total'):.5f} bb  "
                    f"seats {[round(g, 4) for g in st.get('gaps') or []]}  peak {point['rss_peak_mb']} MB")
            if st.get("state") != "running":
                break
            if not stopped_by_us and time.time() - t0 > args.timeout_min * 60:
                log("timeout: stopping the solve")
                api.call("POST", "/api/preflop/stop", {})
                stopped_by_us = True
        meta["solve_seconds"] = round(time.time() - t0, 1) + (prior.get("solve_seconds") or 0)
        meta["stages"] = (prior.get("stages") or ([prior["solve_seconds"]] if prior.get("solve_seconds") else [])) \
            + [round(time.time() - t0, 1)]
        meta["status"] = st
        meta["history"] = (prior.get("history") or []) + history
        if prior.get("server_rss_peak_mb"):
            meta["prior_server_rss_peak_mb"] = prior["server_rss_peak_mb"]
        meta["stopped_by_timeout"] = stopped_by_us
        log("solve ended:", st.get("state"), st.get("stop_reason"), "iteration", st.get("iteration"),
            "gap", st.get("gap_total"), f"in {meta['solve_seconds']}s", st.get("error") or "")
        if st.get("error"):
            raise SystemExit("solve failed: " + st["error"])

        saved = api.call("POST", "/api/preflop/save", {"name": cid})
        meta["save"] = {"file": f"saves/preflop/{cid}.gtop", **(saved or {})}
        meta["server_rss_peak_mb"] = vm_hwm_mb(server.pid)
        log("saved", json.dumps(meta["save"]), "server peak RSS MB", meta["server_rss_peak_mb"])
    finally:
        server.terminate()
        try:
            server.wait(timeout=30)
        except subprocess.TimeoutExpired:
            server.kill()
        server_log.close()
        with open(os.path.join(out, f"{cid}.solve.json"), "w") as f:
            json.dump(meta, f, indent=1)

    # Dump strategies, ranges and per-action EVs from the save.
    raw = os.path.join(out, f"{cid}.raw.json")
    dump_bin = os.path.join(gtopen, "target", "release", "examples", "gtostudy_dump")
    exp = cfg.get("export", {})
    t0 = time.time()
    timer = ["/usr/bin/time", "-v"] if os.path.exists("/usr/bin/time") and sys.platform.startswith("linux") else []
    dump_log = os.path.join(out, f"{cid}.dump.log")
    with open(dump_log, "w") as dlog:
        rc = subprocess.call(timer + [dump_bin, os.path.join(gtopen, meta["save"]["file"]), raw,
                                      str(exp.get("dump_min_prob", 1e-6)), "1"], cwd=gtopen, stderr=dlog)
    meta["dump_seconds"] = round(time.time() - t0, 1)
    text = open(dump_log).read()
    print(text, flush=True)
    for line in text.splitlines():
        if "Maximum resident set size" in line:
            meta["dump_rss_peak_mb"] = round(int(line.split(":")[1]) / 1024, 1)
    if rc != 0:
        raise SystemExit(f"dumper failed ({rc})")
    meta["raw_bytes"] = os.path.getsize(raw)
    with open(os.path.join(out, f"{cid}.solve.json"), "w") as f:
        json.dump(meta, f, indent=1)

    public = os.path.join(out, f"{cid}.json")
    for cmd in ([sys.executable, os.path.join(HERE, "export.py"), "--config", args.config, "--raw", raw,
                 "--solve", os.path.join(out, f"{cid}.solve.json"), "--out", public],
                [sys.executable, os.path.join(HERE, "validate.py"), public],
                [sys.executable, os.path.join(HERE, "summarize.py"), public,
                 "--json", os.path.join(out, f"{cid}.summary.json")]):
        log("+", " ".join(os.path.basename(c) for c in cmd[1:3]))
        if subprocess.call(cmd) != 0:
            raise SystemExit(f"{os.path.basename(cmd[1])} failed")


if __name__ == "__main__":
    main()
