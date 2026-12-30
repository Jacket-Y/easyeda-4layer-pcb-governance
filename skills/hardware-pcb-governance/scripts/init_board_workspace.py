#!/usr/bin/env python3
"""Scaffold a standardized hardware PCB governance directory and checkpoint files."""

from __future__ import annotations

import argparse
import datetime
import json
from pathlib import Path

STANDARD_DIRS = [
    "01_大厂参考文档与手册/A_核心拓扑与布局规范",
    "01_大厂参考文档与手册/B_走线铺铜与寄生参数",
    "02_技术研读与设计规范书",
    "03_重大修改前行动方案/scripts",
    "04_第三方审核方案与监控报告",
    "05_卡点问题与解决方案记录",
    "06_PCB验收截图与网表DRC审计证据",
]


def render_template(src: Path, replacements: dict[str, str]) -> str:
    text = src.read_text(encoding="utf-8")
    for key, value in replacements.items():
        text = text.replace(key, value)
    return text


def write_if_missing(target: Path, content: str, dry_run: bool) -> str:
    if target.exists():
        return f"SKIP (exists): {target}"
    if dry_run:
        return f"WOULD CREATE:  {target}"
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(content, encoding="utf-8")
    return f"CREATED:       {target}"


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Initialize a standardized 6-folder PCB governance workspace."
    )
    parser.add_argument("--dir", required=True, help="Target board directory path")
    parser.add_argument("--name", required=True, help="Board display name")
    parser.add_argument(
        "--profile",
        default="mixed",
        choices=["power_flyback", "sic_driver", "mixed"],
        help="Board topology profile",
    )
    parser.add_argument("--stackup", default="JLC04161H-7628", help="Target 4-layer stackup")
    parser.add_argument("--pcb-uuid", default="", help="Optional EasyEDA PCB UUID")
    parser.add_argument("--sch-uuid", default="", help="Optional EasyEDA schematic UUID")
    parser.add_argument("--dry-run", action="store_true", help="Print actions without writing")
    args = parser.parse_args()

    skill_root = Path(__file__).resolve().parent.parent
    resources = skill_root / "resources"
    board_dir = Path(args.dir).resolve()
    now_iso = datetime.datetime.now().astimezone().isoformat(timespec="seconds")

    print(f"Board workspace: {board_dir}")
    print(f"Board name:      {args.name} (profile={args.profile}, stackup={args.stackup})")
    print(f"Mode:            {'DRY-RUN' if args.dry_run else 'WRITE'}")

    for rel in STANDARD_DIRS:
        p = board_dir / rel
        if p.exists():
            print(f"DIR EXISTS:      {p}")
        elif args.dry_run:
            print(f"WOULD MKDIR:     {p}")
        else:
            p.mkdir(parents=True, exist_ok=True)
            print(f"MKDIR:           {p}")

    replacements = {
        "<BOARD_NAME>": args.name,
        "<PCB_UUID>": args.pcb_uuid or "TBD",
        "<SCH_UUID>": args.sch_uuid or "TBD",
        "<TIMESTAMP>": now_iso,
    }

    charter_text = render_template(resources / "audit_charter_template.md", replacements)
    blocker_text = render_template(resources / "blocker_log_template.md", replacements)
    gate6_text = render_template(resources / "gate6_bringup_template.md", replacements)

    profile_geom_defaults = {
        "power_flyback": {
            "min_slot_count": 0,
            "require_slot_lock": False,
            "bot_smd_to_th_error_mm": 2.50,
            "bot_smd_to_th_warn_mm": 3.00,
            "pour_min_neck_warn_mm": 1.20,
            "isolation_bands_mm": [],
            "circular_keepouts_mm": [],
            "courtyard_ignore_designators": [],
        },
        "sic_driver": {
            "min_slot_count": 2,
            "require_slot_lock": True,
            "bot_smd_to_th_error_mm": 2.50,
            "bot_smd_to_th_warn_mm": 3.00,
            "pour_min_neck_warn_mm": 1.20,
            "isolation_bands_mm": [],
            "circular_keepouts_mm": [],
            "courtyard_ignore_designators": ["PS1"],
        },
        "mixed": {
            "min_slot_count": 1,
            "require_slot_lock": True,
            "bot_smd_to_th_error_mm": 2.50,
            "bot_smd_to_th_warn_mm": 3.00,
            "pour_min_neck_warn_mm": 1.20,
            "isolation_bands_mm": [],
            "circular_keepouts_mm": [],
            "courtyard_ignore_designators": [],
        },
    }
    geom_rules = profile_geom_defaults[args.profile]

    ckpt = json.loads((resources / "checkpoint_schema.json").read_text(encoding="utf-8"))
    ckpt["boardName"] = args.name
    ckpt["boardProfile"] = args.profile
    ckpt["stackup"] = args.stackup
    ckpt["pcbUuid"] = args.pcb_uuid
    ckpt["schematicUuid"] = args.sch_uuid
    ckpt["lastUpdated"] = now_iso
    ckpt["lastAgent"] = "init_board_workspace.py"

    print(
        write_if_missing(
            board_dir / "04_第三方审核方案与监控报告" / "00_独立第三方审核方案.md",
            charter_text,
            args.dry_run,
        )
    )
    print(
        write_if_missing(
            board_dir / "05_卡点问题与解决方案记录" / "卡点问题与解决方案记录.md",
            blocker_text,
            args.dry_run,
        )
    )
    print(
        write_if_missing(
            board_dir / "04_第三方审核方案与监控报告" / "geom_rules.json",
            json.dumps(geom_rules, ensure_ascii=False, indent=2) + "\n",
            args.dry_run,
        )
    )
    print(
        write_if_missing(
            board_dir / "06_PCB验收截图与网表DRC审计证据" / "Gate6_回板实测与反哺记录.md",
            gate6_text,
            args.dry_run,
        )
    )
    print(
        write_if_missing(
            board_dir / "checkpoint.json",
            json.dumps(ckpt, ensure_ascii=False, indent=2) + "\n",
            args.dry_run,
        )
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
