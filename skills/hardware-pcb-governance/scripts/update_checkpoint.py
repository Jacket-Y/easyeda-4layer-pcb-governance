#!/usr/bin/env python3
"""Update a board's checkpoint.json from verified audit tool outputs (with SHA-256 hashes)."""

from __future__ import annotations

import argparse
import datetime
import hashlib
import json
from pathlib import Path
from typing import Any


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def load_json(path: Path) -> dict[str, Any]:
    return json.loads(path.read_text(encoding="utf-8"))


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Synchronize checkpoint.json with snapshot/drc/g4/geom evidence JSON files."
    )
    parser.add_argument("--checkpoint", required=True, help="Path to board checkpoint.json")
    parser.add_argument("--snapshot", help="Path to run_eda_audit snapshot.json")
    parser.add_argument(
        "--set-baseline",
        action="store_true",
        help="Explicitly overwrite frozen Gate 0 baseline from --snapshot",
    )
    parser.add_argument("--drc", help="Path to run_eda_audit drc_raw.json")
    parser.add_argument("--g4", help="Path to run_eda_audit g4_diff.json")
    parser.add_argument("--geom", help="Path to verify_geometry_4layer geom_report.json")
    parser.add_argument("--gate", help="Gate name to update (e.g. 'Gate 0', 'Gate 4')")
    parser.add_argument(
        "--status",
        choices=["PENDING", "IN_PROGRESS", "PASS", "VETO", "SEALED"],
        help="Status for --gate",
    )
    parser.add_argument(
        "--human-signoff",
        action="append",
        default=[],
        help="Human sign-off override, format: 'Gate 2A=APPROVED'",
    )
    parser.add_argument("--agent", default="update_checkpoint.py", help="Updating agent name")
    parser.add_argument("--next-action", help="Override nextAction text")
    args = parser.parse_args()

    ckpt_path = Path(args.checkpoint).resolve()
    ckpt: dict[str, Any] = load_json(ckpt_path) if ckpt_path.exists() else {}

    baseline = ckpt.setdefault("baseline", {})
    latest_audit = ckpt.setdefault("latestAudit", {})
    hashes = ckpt.setdefault("evidenceHashes", {})
    gate_status = ckpt.setdefault("gateStatus", {})
    human_signoffs = ckpt.setdefault("humanSignoffs", {"Gate 0.5": "PENDING", "Gate 2A": "PENDING", "Gate 5": "PENDING"})

    if args.snapshot:
        sp = Path(args.snapshot).resolve()
        snap = load_json(sp)
        pcb = snap.get("pcb", snap)
        comps = pcb.get("components") or pcb.get("pcbComps") or []
        pad_count = sum(len(c.get("pins") or c.get("pads") or []) for c in comps)
        nets = {
            str(p.get("net") or "").strip()
            for c in comps
            for p in (c.get("pins") or c.get("pads") or [])
            if str(p.get("net") or "").strip()
        }
        fills = pcb.get("fills") or []
        slot_ids = sorted(
            str(f.get("id") or f.get("primitiveId") or "")
            for f in fills
            if int(f.get("layer", 0)) == 12
        )
        enabled_layers = snap.get("enabledCopperLayers")
        layer_ids = None
        if isinstance(enabled_layers, list) and enabled_layers:
            layer_ids = [int(l["id"]) if isinstance(l, dict) else int(l) for l in enabled_layers]

        if args.set_baseline or int(baseline.get("compCount", 0)) == 0:
            if layer_ids is not None:
                baseline["enabledCopperLayers"] = layer_ids
            baseline["compCount"] = len(comps)
            baseline["padCount"] = pad_count
            baseline["netCount"] = len(nets)
            baseline["slotFillIds"] = slot_ids
            if snap.get("boardInfo"):
                bi = snap["boardInfo"]
                if bi.get("pcbUuid"):
                    ckpt["pcbUuid"] = bi["pcbUuid"]
                if bi.get("schematicUuid"):
                    ckpt["schematicUuid"] = bi["schematicUuid"]
        else:
            # Preserve frozen Gate 0 baseline; record live delta into latestAudit
            latest_audit["snapshotCompCount"] = len(comps)
            latest_audit["snapshotPadCount"] = pad_count
            latest_audit["snapshotNetCount"] = len(nets)
            latest_audit["snapshotSlotFillIds"] = slot_ids
            if layer_ids is not None:
                latest_audit["snapshotEnabledCopperLayers"] = layer_ids
            frozen_slots = sorted(str(s) for s in (baseline.get("slotFillIds") or []))
            latest_audit["slotIdsMatchBaseline"] = (slot_ids == frozen_slots)
        hashes["snapshot"] = {"file": sp.name, "sha256": sha256_file(sp)}

    if args.drc:
        dp = Path(args.drc).resolve()
        drc = load_json(dp)
        normal_val = drc.get("normal")
        strict_val = drc.get("strict")
        latest_audit["drcNormalPass"] = bool(drc.get("normalPass", normal_val is True))
        latest_audit["drcStrictPass"] = bool(drc.get("strictPass", strict_val is True))
        latest_audit["drcNormalCount"] = (
            sum(int(i.get("count", 0)) for i in normal_val if isinstance(i, dict))
            if isinstance(normal_val, list)
            else (0 if normal_val is True else -1)
        )
        latest_audit["drcStrictCount"] = (
            sum(int(i.get("count", 0)) for i in strict_val if isinstance(i, dict))
            if isinstance(strict_val, list)
            else (0 if strict_val is True else -1)
        )
        hashes["drc"] = {"file": dp.name, "sha256": sha256_file(dp)}

    if args.g4:
        gp = Path(args.g4).resolve()
        g4 = load_json(gp)
        latest_audit["g4Passed"] = bool(g4.get("passed", False))
        latest_audit["g4NetDiffs"] = len(g4.get("netDiffs") or [])
        latest_audit["g4DesDiffs"] = len(g4.get("desDiffs") or [])
        latest_audit["g4UidMismatches"] = len(g4.get("uidMismatches") or [])
        latest_audit["g4ChannelIdDiffs"] = len(g4.get("channelIdDiffs") or [])
        latest_audit["g4SlotCountLayer12"] = int(g4.get("slotCountLayer12", 0))
        hashes["g4"] = {"file": gp.name, "sha256": sha256_file(gp)}

    if args.geom:
        mp = Path(args.geom).resolve()
        geom = load_json(mp)
        summary = geom.get("summary") or {}
        latest_audit["geomErrors"] = int(summary.get("errors", 0))
        latest_audit["geomWarnings"] = int(summary.get("warnings", 0))
        latest_audit["geomSlotFillsLayer12"] = int(summary.get("slotFillsLayer12", 0))
        hashes["geom"] = {"file": mp.name, "sha256": sha256_file(mp)}

    if args.gate:
        ckpt["currentGate"] = args.gate
        if args.status:
            gate_status[args.gate] = args.status

    for item in args.human_signoff:
        if "=" not in item:
            raise ValueError(f"Invalid --human-signoff format (expected 'Gate=STATUS'): {item}")
        gname, sval = item.split("=", 1)
        human_signoffs[gname.strip()] = sval.strip().upper()

    if args.gate and args.status in ("PASS", "SEALED") and human_signoffs.get(args.gate) == "PENDING":
        print(
            f"[WARNING] Gate '{args.gate}' marked {args.status} while humanSignoffs['{args.gate}'] is still PENDING! "
            f"Obtain explicit user sign-off (--human-signoff \"{args.gate}=APPROVED\")."
        )

    if args.next_action:
        ckpt["nextAction"] = args.next_action

    ckpt["lastUpdated"] = datetime.datetime.now().astimezone().isoformat(timespec="seconds")
    ckpt["lastAgent"] = args.agent

    tmp_path = ckpt_path.with_suffix(".json.tmp")
    tmp_path.write_text(json.dumps(ckpt, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    tmp_path.replace(ckpt_path)

    print(f"Updated checkpoint: {ckpt_path}")
    print(json.dumps({"currentGate": ckpt.get("currentGate"), "baseline": baseline, "latestAudit": latest_audit, "evidenceHashes": hashes}, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
