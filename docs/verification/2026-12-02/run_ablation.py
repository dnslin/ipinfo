#!/usr/bin/env python3
"""Actual Node-suite ablations in isolated copies of the current working tree.

Usage: python3 run_ablation.py --source . --output /tmp/ipinfo-ablation-run
Omit --output to create a fresh temporary directory automatically.
Resume interrupted runs with the same --output and --resume.
No source or test file in --source is written. Requires installed dependencies.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import time
import threading
import tempfile
from concurrent.futures import ThreadPoolExecutor

HERE = Path(__file__).resolve().parent
GROUPS = {
    "lookup_format": ["batch-format", "cli-proxy", "domain-lookup", "query-api"],
    "geoip_map": ["geoip", "map-camera", "map-tiles", "map-types"],
    "bgp_network": ["bgp-api", "bgp-chart", "bgp-explorer", "network-api", "network-intel", "network"],
    "client_ui": ["query-store", "theme", "ui-render"],
    "risk": ["risk-admin", "risk-api", "risk-ui", "risk-update", "risk"],
    "connection_guard": ["api-guard", "dual-stack", "ip-detection", "proxy-detection"],
}

# Frozen before the first control. Each mutation changes one behavior at one site.
# None alters input/security guards or reproduces a vulnerability.
PATCHES = [
    ("batch_duplicates", "lib/batch.ts", "return [...new Set(targets)];", "return targets;", "Batch input retains duplicate targets"),
    ("csv_bom", "lib/batch.ts", 'return `\\uFEFF${lines.join("\\r\\n")}\\r\\n`;', 'return `${lines.join("\\r\\n")}\\r\\n`;', "CSV drops UTF-8 BOM"),
    ("csv_longitude", "lib/batch.ts", '["经度", (row) => row.ok ? row.data.location.longitude ?? undefined : undefined]', '["经度", (row) => row.ok ? row.data.location.latitude ?? undefined : undefined]', "CSV longitude column displays latitude"),
    ("cli_padding", "lib/cli-format.ts", 'const size = Math.max(...present.map(([label]) => width(label))) + 2;', 'const size = Math.max(...present.map(([label]) => width(label))) + 1;', "CLI label padding loses a column"),
    ("cli_precision", "lib/cli-format.ts", 'latitude.toFixed(4)', 'latitude.toFixed(3)', "CLI latitude loses one decimal place"),
    ("dns_selection", "lib/lookup.ts", 'ip = resolvedFrom.addresses[0];', 'ip = resolvedFrom.addresses[resolvedFrom.addresses.length - 1];', "Domain query selects last resolved address"),
    ("dns_display", "lib/dns.ts", 'const value = { domain, addresses };', 'const value = { domain: domain.toUpperCase(), addresses };', "Resolved-domain display loses canonical lowercase"),
    ("geoip_coordinates", "lib/geoip/merger.ts", '? { latitude, longitude, accuracy_radius:', '? { latitude: longitude, longitude: latitude, accuracy_radius:', "GeoIP swaps latitude and longitude in converted data"),
    ("geoip_postal", "lib/geoip/merger.ts", 'postal: city.postal?.code,', 'postal: undefined,', "GeoIP drops postal code"),
    ("geoip_zero_accuracy", "lib/geoip/merger.ts", 'if (radius <= 10) return "high";', 'if (radius < 10) return "high";', "10 km GeoIP accuracy falls into medium"),
    ("map_zero", "lib/geoip/map-types.ts", 'if (lat === null || lng === null || !Number.isFinite(lat)', 'if (lat === 0 || lat === null || lng === null || !Number.isFinite(lat)', "Map hides known equator coordinates"),
    ("map_dateline", "lib/map-camera.ts", '360 * Math.round((target.lng - start.lng) / 360)', '360 * Math.floor((target.lng - start.lng) / 360)', "Date-line camera picks the wrong world copy"),
    ("map_zoom", "lib/geoip/map-types.ts", 'high: 13,', 'high: 12,', "High-accuracy map starts one zoom level farther out"),
    ("bgp_limit", "lib/bgp-graph.ts", '{ upstream: 8, downstream: 8, uncertain: 4 }', '{ upstream: 6, downstream: 8, uncertain: 4 }', "Topology drops two strongest upstream slots"),
    ("bgp_sort", "lib/bgp-explorer.ts", 'b.power - a.power || a.asn - b.asn : a.asn - b.asn', 'a.power - b.power || a.asn - b.asn : a.asn - b.asn', "BGP power ordering shows weakest first"),
    ("bgp_country_search", "lib/bgp-explorer.ts", '${neighbor.description} ${neighbor.country_code}`', '${neighbor.description}`', "BGP search stops matching country code"),
    ("routing_origin_order", "lib/network-intel.ts", 'return { prefix: data.prefix, originAsns, rpki:', 'return { prefix: data.prefix, originAsns: [...originAsns].reverse(), rpki:', "Routing origin AS display reverses upstream order"),
    ("rdap_registered", "lib/network-intel.ts", 'registered: event("registration"),', 'registered: event("last changed"),', "RDAP registration time displays last-change time"),
    ("network_error_detail", "lib/network.ts", 'return `${error.message}: ${details.join(", ")}`;', 'return `${error.message}: ${details[0]}`;', "Network diagnostic drops later connection attempts"),
    ("store_error", "lib/store.ts", 'throw new Error(result.error || `查询失败: ${response.status} ${response.statusText}`);', 'throw new Error(`查询失败: ${response.status} ${response.statusText}`);', "Query UI loses server diagnostic text"),
    ("store_history_limit", "lib/store.ts", 'queryHistory: [data, ...history].slice(0, 10)', 'queryHistory: [data, ...history].slice(0, 9)', "Query history retains nine entries instead of ten"),
    ("theme_scheme", "lib/theme.ts", 'root.style.colorScheme = resolvedTheme;', 'root.style.colorScheme = "light";', "Dark theme leaves native controls in light mode"),
    ("ui_coordinates", "components/ip-info-details.tsx", '`${latitude.toFixed(4)}°, ${longitude.toFixed(4)}°`', '`${latitude.toFixed(3)}°, ${longitude.toFixed(3)}°`', "Result coordinates lose a decimal place"),
    ("ui_country_compare", "components/ip-info-details.tsx", 'located === registered ? "一致" : "不一致"', 'located !== registered ? "一致" : "不一致"', "Country comparison reverses its display result"),
    ("risk_historical_class", "lib/risk/assessment.ts", 'return { level: "review", reasons:', 'return { level: "unknown", reasons:', "Synthetic historical match loses its review classification"),
    ("risk_coverage", "lib/risk/assessment.ts", 'available.length === all.length && available.every((signal) => signal.freshness === "fresh")', 'available.length === all.length', "Coverage marks stale available sources complete"),
    ("risk_evidence_time", "components/risk-evidence.tsx", 'label="上游发布"', 'label="来源时间"', "Risk evidence loses specific publication-time label"),
    ("risk_title", "components/ip-risk.tsx", 'no_known_evidence: "未发现已收录的恶意记录"', 'no_known_evidence: "未发现已收录的记录"', "Risk result title drops malicious-record qualifier"),
    ("risk_source_order", "components/risk-evidence.tsx", 'const sources = result.sources.filter(source => entries.some(([, signal]) => signal.sourceId === source.id));', 'const sources = result.sources.filter(source => entries.some(([, signal]) => signal.sourceId === source.id)).reverse();', "Risk evidence source display order reverses"),
    ("homepage_title", "app/layout.tsx", 'title: "IP-Search",', 'title: "IP-Lookup",', "Homepage metadata title changes"),
]

REPORTER = r'''function errorData(error, depth = 0) {
  if (!error) return undefined;
  return {
    name: error.name, message: error.message, code: error.code,
    failureType: error.failureType, stack: error.stack,
    cause: depth < 4 ? errorData(error.cause, depth + 1) : undefined
  };
}
export default async function* (events) {
  for await (const e of events) {
    if (["test:pass", "test:fail", "test:summary"].includes(e.type)) {
      const d = e.data;
      yield JSON.stringify({ type: e.type, name: d.name, file: d.file, line: d.line,
        nesting: d.nesting, details: d.details ? { type: d.details.type,
          error: errorData(d.details.error) } : undefined,
        summary: e.type === "test:summary" ? d : undefined }) + "\n";
    }
  }
}'''

def dump(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n")

def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()

def is_assertion_failure(event):
    details = event.get("details", {})
    error = details.get("error", {})
    if details.get("type") != "test":
        return False
    if error.get("failureType") != "testCodeFailure":
        return False
    while error:
        if error.get("name") == "AssertionError" and error.get("code") == "ERR_ASSERTION":
            return True
        error = error.get("cause")
    return False

def snapshot(source, dest):
    listed = subprocess.check_output(["git", "ls-files", "-co", "--exclude-standard", "-z"], cwd=source).decode().split("\0")
    files = sorted(set(f for f in listed if f and (source / f).is_file()))
    manifest = {}
    for name in files:
        target = dest / name
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(source / name, target)
        manifest[name] = digest(source / name)
    (dest / "node_modules").symlink_to(source / "node_modules", target_is_directory=True)
    return manifest

def run_suite(copy, paths, log):
    cmd = ["node", "--import", "tsx", "--test", "--test-concurrency=4", "--test-timeout=30000", f"--test-reporter={HERE / 'reporter.mjs'}", *paths]
    started = time.monotonic()
    try:
        proc = subprocess.run(cmd, cwd=copy, capture_output=True, text=True, timeout=90,
            env={**os.environ, "GEOIP_PRELOAD": "0", "GEOIP_UPDATE_INTERVAL": "0", "RISK_AUTO_UPDATE": "0", "NO_COLOR": "1"})
        log.with_suffix(".stdout.jsonl").write_text(proc.stdout)
        log.with_suffix(".stderr.log").write_text(proc.stderr)
        events = [json.loads(line) for line in proc.stdout.splitlines() if line.startswith('{"type":')]
        failed = [e for e in events if e["type"] == "test:fail"]
        passed = [e for e in events if e["type"] == "test:pass"]
        summaries = [e["summary"] for e in events if e["type"] == "test:summary"]
        overall = next((s for s in reversed(summaries) if "file" not in s), None)
        if overall is None:
            raise RuntimeError(f"Missing overall test summary; inspect {log}")
        counts = overall["counts"]
        if not counts["tests"]:
            raise RuntimeError(f"No tests executed; inspect {log}")
        if counts["cancelled"] or counts["skipped"] or counts["todo"]:
            raise RuntimeError(f"Cancelled, skipped, or todo tests invalidate this run; inspect {log}")
        if counts["failed"] != len(failed):
            raise RuntimeError(f"Failed-test count differs from failure events; inspect {log}")
        if any(not is_assertion_failure(event) for event in failed):
            raise RuntimeError(f"Setup, import, process, or non-assertion failure; inspect {log}")
        expected_exit = 1 if failed else 0
        if proc.returncode != expected_exit:
            raise RuntimeError(f"Unexpected test process exit {proc.returncode}; inspect {log}")
        files = sorted(set(str(Path(e["file"]).relative_to(copy)) for e in failed if e.get("file") and Path(e["file"]).is_relative_to(copy)))
        return {"exit": proc.returncode, "seconds": round(time.monotonic() - started, 3), "paths": paths,
            "failures": failed, "failureFiles": files, "passEvents": len(passed), "summaries": summaries}
    except subprocess.TimeoutExpired as e:
        log.with_suffix(".stderr.log").write_text("PROCESS TIMEOUT\n" + str(e))
        raise RuntimeError(f"Test process timed out; inspect {log}") from e

def main():
    global HERE
    parser = argparse.ArgumentParser()
    parser.add_argument("--source", type=Path, required=True)
    parser.add_argument("--resume", action="store_true")
    parser.add_argument("--control-only", action="store_true")
    parser.add_argument("--workers", type=int, default=2)
    parser.add_argument("--output", type=Path, help="Run artifacts directory outside the source checkout; default creates a fresh temporary directory")
    args = parser.parse_args()
    source = args.source.resolve()
    if args.resume and args.output is None:
        parser.error("--resume requires the previous --output directory")
    HERE = args.output.resolve() if args.output else Path(tempfile.mkdtemp(prefix="ipinfo-ablation-" )).resolve()
    if HERE.is_relative_to(source):
        parser.error("--output must be outside --source so the source checkout stays untouched")
    marker = HERE / "workspace.json"
    if args.resume:
        if not marker.is_file():
            parser.error("--resume requires this driver's workspace.json marker")
        workspace = json.loads(marker.read_text())
        if workspace.get("format") != "ipinfo-suite-ablation-v2":
            parser.error("--resume workspace marker has an unknown format")
        manifest_path = HERE / "snapshot-manifest.json"
        if not manifest_path.is_file() or digest(manifest_path) != workspace.get("manifestSha256"):
            parser.error("--resume workspace manifest does not match its marker")
    elif HERE.exists() and any(HERE.iterdir()):
        parser.error("--output must be empty for a fresh run")
    HERE.mkdir(parents=True, exist_ok=True)
    print(f"Artifacts: {HERE}", file=sys.stderr, flush=True)
    baseline = HERE / "snapshot"
    if baseline.exists() and not args.resume:
        parser.error("--output already contains a snapshot; choose a fresh directory or use --resume")
    if not baseline.exists():
        baseline.mkdir()
        manifest = snapshot(source, baseline)
        dump(HERE / "snapshot-manifest.json", manifest)
        dump(marker, {
            "format": "ipinfo-suite-ablation-v2",
            "manifestSha256": digest(HERE / "snapshot-manifest.json"),
        })
    else:
        manifest = json.loads((HERE / "snapshot-manifest.json").read_text())
        changed_inputs = [name for name, sha in manifest.items() if not (source / name).exists() or digest(source / name) != sha]
        if changed_inputs:
            parser.error("--source differs from the saved snapshot; choose a fresh --output directory")
        changed_snapshot = [name for name, sha in manifest.items() if not (baseline / name).exists() or digest(baseline / name) != sha]
        if changed_snapshot:
            parser.error("--resume snapshot content differs from its saved manifest")
    (HERE / "reporter.mjs").write_text(REPORTER)
    paths = sorted(str(p.relative_to(baseline)) for p in (baseline / "tests").glob("*.test.ts"))
    flattened = sorted(f"tests/{name}.test.ts" for group in GROUPS.values() for name in group)
    assert paths == flattened, (set(paths) - set(flattened), set(flattened) - set(paths))
    for ident, file, old, new, description in PATCHES:
        assert (baseline / file).read_text().count(old) == 1, (ident, file, old)
    plan = {"head": subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=source).decode().strip(),
        "snapshotFiles": len(manifest), "nodeVersion": subprocess.check_output(["node", "-v"]).decode().strip(),
        "groups": GROUPS, "patches": [{"id": i, "file": f, "old": o, "new": n, "description": d} for i,f,o,n,d in PATCHES],
        "execution": {"concurrentMutationCopies": args.workers, "concurrentTestFilesPerSuite": 4},
        "sourceStaticClass": {"removedTestFiles": [], "reason": "No unit tests read product source; two read runtime-created cache/snapshot JSON. Source-static class is empty."},
        "unit": "one independently applied one-site behavioral mutation", "decision": "Count a mutant as detected only when tests have assertion-level failures and the unmodified control passes; report survivors and each group's exclusive detections.",
        "limits": ["Purposive 30-mutation sample, no claim about every possible regression", "One run per mutation/variant; control at beginning/end", "No security bypass or vulnerability mutations", "Snapshot includes untracked sources; dependencies are shared read-only by symlink", "Timing is diagnostic only, not a performance benchmark"]}
    dump(HERE / "plan.json", plan)
    results_file = HERE / "runs.json"
    results = json.loads(results_file.read_text()) if args.resume and results_file.exists() else []
    done = {(r["mutation"], r["variant"]) for r in results}
    variants = {"full": paths, **{f"without_{group}": [p for p in paths if p not in {f"tests/{n}.test.ts" for n in names}] for group, names in GROUPS.items()}, "without_source_static": paths}
    (HERE / "logs").mkdir(exist_ok=True)
    jobs = [("control", None), *[(p[0], p) for p in PATCHES], ("control_end", None)]
    if args.control_only:
        jobs = jobs[:1]
    lock = threading.Lock()
    stop_requested = threading.Event()
    def run_job(job):
        if stop_requested.is_set():
            return
        ident, patch = job
        work = HERE / "copies" / ident
        if work.exists(): shutil.rmtree(work)
        shutil.copytree(baseline, work, symlinks=True)
        if patch:
            _, file, old, new, _ = patch
            target = work / file
            target.write_text(target.read_text().replace(old, new, 1))
        for variant, selected in variants.items():
            if stop_requested.is_set():
                return
            if (ident, variant) in done: continue
            try:
                observation = run_suite(work, selected, HERE / "logs" / f"{ident}__{variant}")
            except Exception:
                stop_requested.set()
                raise
            row = {"mutation": ident, "variant": variant, **observation}
            with lock:
                results.append(row)
                dump(results_file, results)
                print(json.dumps({k: row[k] for k in ["mutation", "variant", "exit", "failureFiles", "passEvents", "seconds"]}), flush=True)
            if ident == "control" and row["exit"] != 0:
                raise RuntimeError("Unmodified control failed; resolve experiment environment before interpreting mutations")
    run_job(jobs[0])
    if len(jobs) > 1:
        with ThreadPoolExecutor(max_workers=args.workers) as pool:
            list(pool.map(run_job, jobs[1:-1]))
        run_job(jobs[-1])
    changed = [name for name, sha in manifest.items() if not (source / name).exists() or digest(source / name) != sha]
    dump(HERE / "source-integrity.json", {"changedPaths": changed, "snapshotManifestEntries": len(manifest)})
    if changed:
        print("WARNING: original tree changed during experiment: " + repr(changed), file=sys.stderr)
    summarize(plan, results)

def summarize(plan, runs):
    indexed_runs = {}
    for row in runs:
        indexed_runs[(row["mutation"], row["variant"])] = row

    mutation_ids = [patch["id"] for patch in plan["patches"]]
    groups = plan["groups"]
    variants = ["full"]
    for group in groups:
        variants.append(f"without_{group}")
    variants.append("without_source_static")

    group_for_file = {}
    for group, names in groups.items():
        for name in names:
            group_for_file[f"tests/{name}.test.ts"] = group

    def counts(row):
        for entry in reversed(row["summaries"]):
            if "file" not in entry:
                return entry["counts"]
        return {}

    def detected(row):
        failures = row["failures"]
        return (
            row["exit"] == 1
            and bool(row["failureFiles"])
            and bool(failures)
            and all(is_assertion_failure(event) for event in failures)
        )

    full_runs = {}
    for mutation in mutation_ids:
        row = indexed_runs.get((mutation, "full"))
        if row:
            full_runs[mutation] = row

    mutation_rows = []
    mismatches = []
    for patch in plan["patches"]:
        mutation = patch["id"]
        if mutation not in full_runs:
            continue
        full_failures = full_runs[mutation]["failureFiles"]
        observations = {}
        for variant in variants:
            row = indexed_runs.get((mutation, variant))
            if not row:
                continue
            observations[variant] = {
                "detected": detected(row),
                "exit": row["exit"],
                "failedTests": counts(row).get("failed"),
                "failureFiles": row["failureFiles"],
            }
            expected = sorted(set(full_failures) & set(row["paths"]))
            if expected != row["failureFiles"]:
                mismatches.append({
                    "mutation": mutation,
                    "variant": variant,
                    "expectedFilesFromFull": expected,
                    "actual": row["failureFiles"],
                })
        mutation_rows.append({
            "mutation": mutation,
            "description": patch["description"],
            "fullFailureFiles": full_failures,
            "variants": observations,
        })

    controls = []
    control_errors = []
    for (mutation, variant), row in indexed_runs.items():
        if not mutation.startswith("control"):
            continue
        control = {
            "mutation": mutation,
            "variant": variant,
            "exit": row["exit"],
            "counts": counts(row),
        }
        controls.append(control)
        if row["exit"] != 0 or control["counts"].get("failed") != 0:
            control_errors.append(control)

    group_rows = []
    full_control_tests = counts(indexed_runs[("control", "full")])["tests"]
    for group, names in groups.items():
        seen = []
        exclusive = []
        for mutation, row in full_runs.items():
            failing_groups = set()
            for name in row["failureFiles"]:
                failing_groups.add(group_for_file[name])
            if group in failing_groups:
                seen.append(mutation)
            if failing_groups == {group}:
                exclusive.append(mutation)
        ablated_runs = []
        for mutation in mutation_ids:
            row = indexed_runs.get((mutation, f"without_{group}"))
            if row:
                ablated_runs.append(row)
        ablated_control = indexed_runs[("control", f"without_{group}")]
        group_rows.append({
            "group": group,
            "files": len(names),
            "controlTests": full_control_tests - counts(ablated_control)["tests"],
            "mutationsDetectedByGroup": len(seen),
            "exclusiveDetections": len(exclusive),
            "overlapDetections": len(set(seen) - set(exclusive)),
            "actualRunsWithoutGroup": len(ablated_runs),
            "actualDetectedWithoutGroup": sum(detected(row) for row in ablated_runs),
            "exclusiveMutations": exclusive,
        })

    file_rows = []
    pair_rows = []
    for name in sorted(group_for_file):
        detections = 0
        exclusive = 0
        for row in full_runs.values():
            detections += name in row["failureFiles"]
            exclusive += row["failureFiles"] == [name]
        file_rows.append({
            "file": name,
            "detectedMutations": detections,
            "exclusiveMutations": exclusive,
        })
        for other in sorted(group_for_file):
            if name >= other:
                continue
            overlap = 0
            for row in full_runs.values():
                if name in row["failureFiles"] and other in row["failureFiles"]:
                    overlap += 1
            if overlap:
                pair_rows.append({"files": [name, other], "mutations": overlap})

    static_runs = []
    static_differences = []
    for mutation in mutation_ids:
        row = indexed_runs.get((mutation, "without_source_static"))
        if not row:
            continue
        static_runs.append(row)
        if row["failureFiles"] != full_runs[mutation]["failureFiles"]:
            static_differences.append(mutation)

    survivors = []
    invalid_runs = []
    for mutation, row in full_runs.items():
        if row["exit"] == 0:
            survivors.append(mutation)
        elif not detected(row):
            invalid_runs.append(mutation)
    expected_runs = (len(mutation_ids) + 2) * len(variants)
    result = {
        "complete": len(runs) == expected_runs,
        "actualSuiteRuns": len(runs),
        "expectedSuiteRuns": expected_runs,
        "controls": controls,
        "controlErrors": control_errors,
        "sampleMutations": len(mutation_ids),
        "fullRunMutationsCompleted": len(full_runs),
        "fullDetected": sum(detected(row) for row in full_runs.values()),
        "fullSurvived": len(survivors),
        "fullInvalidRuns": invalid_runs,
        "survivingMutations": survivors,
        "sourceStatic": {
            **plan["sourceStaticClass"],
            "actualRuns": len(static_runs),
            "actualDetections": sum(detected(row) for row in static_runs),
            "differenceFromFull": static_differences,
        },
        "groups": group_rows,
        "perFile": file_rows,
        "pairOverlap": pair_rows,
        "actualVsProjectionMismatches": mismatches,
        "mutations": mutation_rows,
    }
    dump(HERE / "compact-results.json", result)

if __name__ == "__main__": main()
