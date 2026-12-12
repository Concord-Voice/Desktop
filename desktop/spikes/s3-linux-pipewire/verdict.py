#!/usr/bin/env python3
"""Classifier and row manifest for the S3 Linux PipeWire probe (issue #201)."""
import json
import sys

SCHEMA = 1
GATES = ("pw", "wp", "pulse", "alsa", "jack", "gst", "meter", "capture")

TONE_DBFS = -12.0
PRESENT_DBFS = -40.0
PRESENT_OVER_REF_DB = 20.0
ABSENT_DBFS = -70.0
TRUNCATED_FRACTION = 0.5
RATE_MIN_FRACTION = 0.9

NOT_OBSERVED = frozenset(
    {
        "TOOL_MISSING",
        "DAEMON_NOT_READY",
        "PULSE_NOT_PIPEWIRE",
        "INSTRUMENT_FAILED",
        "CLIENT_NOT_STARTED",
        "CAPTURE_NOT_STARTED",
        "NO_FRAMES",
        "TRUNCATED",
        "AMBIGUOUS_LEVEL",
        "UNSTABLE",
        "ROW_CRASHED",
        "TIMED_OUT",
        "DESKTOP_ONLY",
        "NOT_RUN",
        "CAPTURE_PATH_DEAD",
        "NOTHING_PLAYING",
    }
)

CONCLUSIVE = frozenset(
    {
        "TONE_PRESENT",
        "TONE_ABSENT",
        "ISOLATED",
        "LEAK",
        "WRONG_NODE_SET",
        "MEASURED",
    }
)

ROWS = [
    # P0
    {"id": "0.1", "kind": "tools", "needs": (), "mode": "headless", "predicted": "MEASURED"},
    {"id": "0.2", "kind": "session", "needs": ("pw", "wp", "pulse"), "mode": "headless", "predicted": "MEASURED"},
    {"id": "0.3", "kind": "meter", "needs": ("meter",), "mode": "any", "predicted": "MEASURED"},
    {"id": "0.4", "kind": "capture_control", "needs": ("pw", "wp", "pulse", "meter", "capture"), "mode": "headless", "predicted": "TONE_PRESENT"},
    # Q1
    {"id": "1.1", "kind": "ident", "needs": ("pw", "wp"), "mode": "headless", "predicted": "MEASURED"},
    {"id": "1.2", "kind": "ident", "needs": ("pw", "wp", "pulse"), "mode": "headless", "predicted": "MEASURED"},
    {"id": "1.3", "kind": "ident", "needs": ("pw", "wp", "alsa"), "mode": "headless", "predicted": "MEASURED"},
    {"id": "1.4", "kind": "ident", "needs": ("pw", "wp", "jack", "gst"), "mode": "headless", "predicted": "MEASURED"},
    {"id": "1.5", "kind": "ident", "needs": ("pw", "wp", "pulse", "gst"), "mode": "headless", "predicted": "MEASURED"},
    {"id": "1.6", "kind": "ident", "needs": ("pw", "wp", "pulse", "gst"), "mode": "headless", "predicted": "MEASURED"},
    {"id": "1.7", "kind": "signal", "needs": ("pw", "wp", "pulse", "meter", "capture"), "mode": "headless", "predicted": "TONE_PRESENT"},
    {"id": "1.8", "kind": "signal", "needs": ("pw", "wp", "pulse", "meter", "capture"), "mode": "headless", "predicted": "TONE_PRESENT"},
    {"id": "1.9", "kind": "ident", "needs": ("pw", "wp", "pulse", "meter", "capture"), "mode": "headless", "predicted": "MEASURED"},
    {"id": "1.10", "kind": "ident", "needs": ("pw", "wp", "pulse", "meter", "capture"), "mode": "headless", "predicted": "MEASURED"},
    {"id": "1.15", "kind": "ident", "needs": ("pw", "wp", "pulse"), "mode": "headless", "predicted": "MEASURED"},
    {"id": "1.11", "kind": "ident", "needs": (), "mode": "desktop", "predicted": "DESKTOP_ONLY"},
    {"id": "1.12", "kind": "ident", "needs": (), "mode": "desktop", "predicted": "DESKTOP_ONLY"},
    {"id": "1.13", "kind": "ident", "needs": (), "mode": "desktop", "predicted": "DESKTOP_ONLY"},
    {"id": "1.14", "kind": "ident", "needs": (), "mode": "desktop", "predicted": "DESKTOP_ONLY"},
    {"id": "1.16", "kind": "ident", "needs": (), "mode": "desktop", "predicted": "DESKTOP_ONLY"},
    # Q2
    {"id": "2.1", "kind": "signal", "needs": ("pw", "wp", "pulse", "meter", "capture"), "mode": "headless", "predicted": "TONE_PRESENT"},
    {"id": "2.2", "kind": "signal", "needs": ("pw", "wp", "pulse", "meter", "capture"), "mode": "headless", "predicted": "TONE_PRESENT"},
    {"id": "2.3", "kind": "rate", "needs": ("pw", "wp", "pulse", "meter", "capture"), "mode": "headless", "predicted": "MEASURED"},
    {"id": "2.4", "kind": "links", "needs": ("pw", "wp", "pulse", "meter", "capture"), "mode": "headless", "predicted": "MEASURED"},
    {"id": "2.5", "kind": "signal", "needs": ("pw", "wp", "pulse", "meter", "capture"), "mode": "headless", "predicted": "TONE_PRESENT"},
    {"id": "2.6", "kind": "ratio", "needs": ("pw", "wp", "pulse", "meter", "capture"), "mode": "headless", "predicted": "MEASURED"},
    {"id": "2.7b", "kind": "rate", "needs": ("pw", "wp", "meter", "capture"), "mode": "headless", "predicted": "MEASURED"},
    {"id": "2.7c", "kind": "rate", "needs": ("pw", "wp", "pulse", "meter", "capture"), "mode": "headless", "predicted": "MEASURED"},
    {"id": "2.8", "kind": "links", "needs": ("pw", "wp", "pulse", "capture"), "mode": "headless", "predicted": "MEASURED"},
    {"id": "2.9", "kind": "links", "needs": ("pw", "wp", "pulse", "meter", "capture"), "mode": "headless", "predicted": "MEASURED"},
    {"id": "2.10", "kind": "links", "needs": ("pw", "wp", "pulse", "meter", "capture"), "mode": "headless", "predicted": "MEASURED"},
    {"id": "2.11a", "kind": "signal", "needs": ("pw", "wp", "pulse", "meter", "capture"), "mode": "headless", "predicted": "TONE_ABSENT"},
    {"id": "2.11b", "kind": "signal", "needs": ("pw", "wp", "pulse", "meter", "capture"), "mode": "headless", "predicted": "TONE_PRESENT"},
    {"id": "2.11c", "kind": "signal", "needs": ("pw", "wp", "pulse", "meter", "capture"), "mode": "headless", "predicted": "TONE_ABSENT"},
    {"id": "2.11d", "kind": "signal", "needs": ("pw", "wp", "pulse", "meter", "capture"), "mode": "headless", "predicted": "TONE_ABSENT"},
    {"id": "2.11e", "kind": "signal", "needs": ("pw", "wp", "pulse", "meter", "capture"), "mode": "headless", "predicted": "TONE_ABSENT"},
    {"id": "2.11f", "kind": "signal", "needs": ("pw", "wp", "pulse", "meter", "capture"), "mode": "headless", "predicted": "TONE_ABSENT"},
    {"id": "2.12", "kind": "ident", "needs": ("pw", "wp", "pulse", "capture"), "mode": "headless", "predicted": "MEASURED"},
    {"id": "2.13", "kind": "links", "needs": (), "mode": "desktop", "predicted": "DESKTOP_ONLY"},
    {"id": "2.14", "kind": "ident", "needs": (), "mode": "desktop", "predicted": "DESKTOP_ONLY"},
    # Q3
    {"id": "3.1", "kind": "control", "needs": ("pw", "wp", "pulse", "meter", "capture"), "mode": "headless", "predicted": "ISOLATED"},
    {"id": "3.2", "kind": "control", "needs": ("pw", "wp", "pulse", "meter", "capture"), "mode": "headless", "predicted": "NOTHING_PLAYING"},
    # Q4
    {"id": "4.1", "kind": "manual", "needs": (), "mode": "manual", "predicted": "DESKTOP_ONLY"},
    # Q5
    {"id": "5.1", "kind": "manual", "needs": (), "mode": "desktop", "predicted": "DESKTOP_ONLY"},
    {"id": "5.2", "kind": "manual", "needs": (), "mode": "desktop", "predicted": "DESKTOP_ONLY"},
    # Q7
    {"id": "7.1", "kind": "session", "needs": ("pw", "wp", "pulse"), "mode": "runner", "predicted": "MEASURED"},
    {"id": "7.2", "kind": "lib", "needs": ("pw",), "mode": "headless", "predicted": "MEASURED"},
    {"id": "7.3", "kind": "lib", "needs": (), "mode": "desktop", "predicted": "DESKTOP_ONLY"},
]

ROWS_BY_ID = {r["id"]: r for r in ROWS}


def conclusive(outcome: str) -> bool:
    return outcome in CONCLUSIVE


def tone_state(dbfs: float, offtone_ref_dbfs: float) -> str:
    if dbfs >= PRESENT_DBFS and (dbfs - offtone_ref_dbfs) >= PRESENT_OVER_REF_DB:
        return "present"
    if dbfs <= ABSENT_DBFS:
        return "absent"
    return "ambiguous"


def control_outcome(include: dict, exclude: dict, reference: dict) -> str:
    if reference.get("1000") != "present" and reference.get("2300") != "present":
        return "CAPTURE_PATH_DEAD"
    if (
        include.get("1000") == "present"
        and include.get("2300") == "absent"
        and exclude.get("1000") == "absent"
        and exclude.get("2300") == "present"
        and reference.get("1000") == "present"
        and reference.get("2300") == "present"
    ):
        return "ISOLATED"
    if include.get("2300") == "present":
        return "LEAK"
    return "WRONG_NODE_SET"


def _classify_signal_body(body: dict, tone_key: str) -> str:
    frames = body.get("frames", 0)
    expected = body.get("expected", 0)
    if frames <= 0:
        return "NO_FRAMES"
    if expected > 0 and frames < expected * TRUNCATED_FRACTION:
        return "TRUNCATED"
    tones = body.get("tones", {})
    if tone_key not in tones:
        return "INSTRUMENT_FAILED"
    state = tone_state(float(tones[tone_key]), float(body.get("offtone_dbfs", -999.0)))
    if state == "present":
        return "TONE_PRESENT"
    if state == "absent":
        return "TONE_ABSENT"
    return "AMBIGUOUS_LEVEL"


def _classify_control_record(rec: dict) -> str:
    inc = rec.get("include")
    exc = rec.get("exclude")
    ref = rec.get("reference")
    if not (isinstance(inc, dict) and isinstance(exc, dict) and isinstance(ref, dict)):
        return "INSTRUMENT_FAILED"
    legs = (inc, exc, ref)
    if all(leg.get("frames", 0) <= 0 for leg in legs):
        return "NOTHING_PLAYING"
    for leg in legs:
        exp = leg.get("expected", 0)
        if exp > 0 and 0 < leg.get("frames", 0) < exp * TRUNCATED_FRACTION:
            return "TRUNCATED"

    def _leg_states(leg: dict) -> dict:
        if leg.get("frames", 0) <= 0:
            return {"1000": "absent", "2300": "absent"}
        tones = leg.get("tones", {})
        off = float(leg.get("offtone_dbfs", -999.0))
        return {
            "1000": tone_state(float(tones.get("1000", -999.0)), off),
            "2300": tone_state(float(tones.get("2300", -999.0)), off),
        }

    return control_outcome(_leg_states(inc), _leg_states(exc), _leg_states(ref))


def _classify_repeat(row: dict, recs: list[dict]) -> str:
    # 1. Failed gate record
    for rec in recs:
        if rec.get("kind") == "gate" and not rec.get("ok", True):
            code = rec.get("code", "")
            return code if code in NOT_OBSERVED else "INSTRUMENT_FAILED"

    # 2. End record
    ends = [r for r in recs if r.get("kind") == "end"]
    if not ends:
        return "ROW_CRASHED"
    end_status = ends[-1].get("status")
    if end_status == "timeout":
        return "TIMED_OUT"
    if end_status != "ok":
        return "ROW_CRASHED"

    kind = row["kind"]
    row_id = row["id"]

    if kind == "control":
        ctrls = [r for r in recs if r.get("kind") == "control"]
        if not ctrls:
            return "INSTRUMENT_FAILED"
        return _classify_control_record(ctrls[-1])

    if kind == "capture_control":
        idents = [r for r in recs if r.get("kind") == "ident"]
        sigs = [r for r in recs if r.get("kind") == "signal"]
        if not sigs:
            return "NO_FRAMES"
        if idents:
            ident = idents[-1]
            if not ident.get("comm_ok", False):
                return "INSTRUMENT_FAILED"
            sec_pid = ident.get("keys", {}).get("pipewire.sec.pid")
            if sec_pid is not None and ident.get("spawned_pid") is not None:
                if int(sec_pid) != int(ident["spawned_pid"]):
                    return "INSTRUMENT_FAILED"
        unlinked = [s for s in sigs if s.get("tag") == "unlinked"]
        if unlinked and unlinked[-1].get("frames", 0) > 0:
            return "INSTRUMENT_FAILED"
        linked = [s for s in sigs if s.get("tag") == "linked"]
        target_sig = linked[-1] if linked else sigs[-1]
        frames = target_sig.get("frames", 0)
        expected = target_sig.get("expected", 0)
        if frames <= 0:
            return "NO_FRAMES"
        if expected > 0 and frames < expected * RATE_MIN_FRACTION:
            return "TRUNCATED"
        return _classify_signal_body(target_sig, "1000")

    if kind == "signal":
        sigs = [r for r in recs if r.get("kind") == "signal"]
        if not sigs:
            return "NO_FRAMES"
        if row_id == "2.2":
            r1 = _classify_signal_body(sigs[-1], "1000")
            if r1 != "TONE_PRESENT":
                return r1
            return _classify_signal_body(sigs[-1], "1500")
        tone_key = "3700" if row_id.startswith("2.11") else "1000"
        return _classify_signal_body(sigs[-1], tone_key)

    if kind == "rate":
        rates = [r for r in recs if r.get("kind") == "rate"]
        if not rates:
            return "NO_FRAMES"
        if all(r.get("frames", 0) <= 0 for r in rates):
            return "NO_FRAMES"
        met_min = any(
            r.get("expected", 0) > 0 and r.get("frames", 0) >= r.get("expected", 0) * RATE_MIN_FRACTION
            for r in rates
        )
        if not met_min:
            return "TRUNCATED"
        return "MEASURED"

    if kind == "ratio":
        ratios = [r for r in recs if r.get("kind") == "ratio"]
        if not ratios:
            return "INSTRUMENT_FAILED"
        return "MEASURED"

    if kind == "ident":
        idents = [r for r in recs if r.get("kind") == "ident"]
        if not idents:
            return "INSTRUMENT_FAILED"
        if any(r.get("comm_ok") is False for r in idents):
            return "INSTRUMENT_FAILED"
        return "MEASURED"

    if kind == "links":
        links = [r for r in recs if r.get("kind") == "links"]
        if not links:
            return "INSTRUMENT_FAILED"
        return "MEASURED"

    if kind == "meter":
        sigs = [r for r in recs if r.get("kind") == "signal"]
        if sigs:
            by_tag = {s.get("tag"): s for s in sigs}
            if "own_tone" in by_tag:
                if _classify_signal_body(by_tag["own_tone"], "1000") != "TONE_PRESENT":
                    return "INSTRUMENT_FAILED"
                for other in ("1500", "2300", "3700"):
                    if _classify_signal_body(by_tag["own_tone"], other) != "TONE_ABSENT":
                        return "INSTRUMENT_FAILED"
            if "zeros" in by_tag:
                for t in ("1000", "1500", "2300", "3700"):
                    if _classify_signal_body(by_tag["zeros"], t) != "TONE_ABSENT":
                        return "INSTRUMENT_FAILED"
            if "short" in by_tag:
                if _classify_signal_body(by_tag["short"], "1000") != "TRUNCATED":
                    return "INSTRUMENT_FAILED"
        return "MEASURED"

    if kind in ("tools", "session", "lib"):
        return "MEASURED"

    return "INSTRUMENT_FAILED"


def classify(row: dict, records: list[dict]) -> str:
    if row["mode"] in ("desktop", "manual"):
        return "DESKTOP_ONLY"
    if not records:
        return "NOT_RUN"

    by_rep: dict[int, list[dict]] = {}
    for rec in records:
        rep = rec.get("rep", 1)
        by_rep.setdefault(rep, []).append(rec)

    outcomes = [_classify_repeat(row, by_rep[rep]) for rep in sorted(by_rep)]
    if len(set(outcomes)) > 1:
        return "UNSTABLE"
    return outcomes[0]


def _question_for(row_id: str) -> str:
    prefix = row_id.split(".", 1)[0]
    if prefix == "0":
        return "P0"
    return f"Q{prefix}"


def _parse_lines(lines) -> tuple[list[dict], int]:
    parsed: list[dict] = []
    for lineno, raw in enumerate(lines, 1):
        text = raw.strip()
        if not text:
            continue
        try:
            obj = json.loads(text)
        except json.JSONDecodeError as exc:
            sys.stderr.write(f"verdict.py: line {lineno}: invalid JSON: {exc}\n")
            return [], 3
        if not isinstance(obj, dict):
            sys.stderr.write(f"verdict.py: line {lineno}: record must be a JSON object\n")
            return [], 3
        if obj.get("v") != SCHEMA:
            sys.stderr.write(f"verdict.py: line {lineno}: unsupported schema version {obj.get('v')!r}\n")
            return [], 3
        row_id = obj.get("row")
        if row_id is not None and row_id != "_group" and row_id not in ROWS_BY_ID:
            sys.stderr.write(f"verdict.py: line {lineno}: unknown row id {row_id!r}\n")
            return [], 3
        parsed.append(obj)
    return parsed, 0


def main(argv: list[str] | None = None) -> int:
    args = sys.argv[1:] if argv is None else argv
    if args == ["--list-rows"]:
        for row in ROWS:
            print(f"{row['id']}\t{row['mode']}")
        return 0

    raw_lines: list[str] = []
    if args:
        for path in args:
            with open(path, "r", encoding="utf-8") as handle:
                raw_lines.extend(handle.readlines())
    else:
        raw_lines = sys.stdin.readlines()

    records, err_rc = _parse_lines(raw_lines)
    if err_rc != 0:
        return err_rc

    by_image: dict[str, list[dict]] = {}
    for rec in records:
        img = str(rec.get("image", "unknown"))
        by_image.setdefault(img, []).append(rec)

    if not by_image:
        sys.stderr.write("verdict.py: no records supplied\n")
        return 4

    any_invalid = False
    for img, img_recs in by_image.items():
        print(f"=== Image: {img} ===")

        survivors_total = 0
        for rec in img_recs:
            if rec.get("row") == "_group":
                surv = int(rec.get("survivors", 0) or 0)
                if surv > 0:
                    survivors_total += surv
                    grp = rec.get("group", "unknown")
                    print(f"WARNING: group {grp} left {surv} survivor(s) — run marked SUSPECT")

        by_row: dict[str, list[dict]] = {}
        for rec in img_recs:
            rid = rec.get("row")
            if rid and rid != "_group":
                by_row.setdefault(rid, []).append(rec)

        outcomes: dict[str, str] = {}
        for row in ROWS:
            outcomes[row["id"]] = classify(row, by_row.get(row["id"], []))

        # Spec §7: 2.11b (autoconnect-on) is the containment positive control;
        # without 3700 Hz there, absence on 2.11a/c/d/e/f proves nothing (but
        # never overwrite a positive leak detection such as TONE_PRESENT or LEAK).
        if outcomes.get("2.11b") != "TONE_PRESENT":
            for cid in ("2.11a", "2.11c", "2.11d", "2.11e", "2.11f"):
                if outcomes.get(cid) == "TONE_ABSENT":
                    outcomes[cid] = "INSTRUMENT_FAILED"

        c04 = conclusive(outcomes["0.4"])
        c31 = conclusive(outcomes["3.1"])
        valid = c04 and c31
        if not valid:
            any_invalid = True
            print(f"INVALID RUN for {img}: control 0.4={outcomes['0.4']}, control 3.1={outcomes['3.1']} (0 rows counted)")

        for row in ROWS:
            rid = row["id"]
            out = outcomes[rid]
            if rid == "3.2":
                status = "self-check matched" if out == "NOTHING_PLAYING" else "self-check not matched"
                print(f"  {rid}\t{out}\t({status})")
            else:
                print(f"  {rid}\t{out}")

        questions = ("P0", "Q1", "Q2", "Q3", "Q7")
        for q in questions:
            q_rows = [
                r
                for r in ROWS
                if _question_for(r["id"]) == q
                and r["mode"] in ("headless", "any")
                and r["id"] != "3.2"
            ]
            total_headless = len(q_rows)
            conc_count = sum(1 for r in q_rows if conclusive(outcomes[r["id"]])) if valid else 0
            print(f"  {q}: {conc_count} / {total_headless}")

        if survivors_total > 0:
            print(f"  status: SUSPECT (survivors={survivors_total})")

    return 4 if any_invalid else 0


if __name__ == "__main__":
    raise SystemExit(main())
