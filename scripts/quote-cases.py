#!/usr/bin/env python3
"""Regenerate tests/quote/cases.json from the brain's own quote.py (the source of truth).

  python3 scripts/quote-cases.py /path/to/ninety9-brain

Runs quote.py --json for each case below and saves its output next to the inputs, plus a
copy of the brain's Pricing/price-book.json as the test fixture (tests/quote/price-book.json,
with the brain commit it came from). tests/quote/quote_test.ts then checks src/lib/quote.ts
gives the same answers, to the cent. Read-only on the brain.
"""
import datetime, json, os, subprocess, sys

ROOT = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
OUT = os.path.join(ROOT, "tests", "quote")

# (name, lead text, fields). Field names are quote.py's flags (prints-cost -> prints_cost).
CASES = [
    ("event text: corporate party with budget", "need photo and video for a corporate holiday party, 4 hours, Dallas, ~120 guests, budget 900", {}),
    ("event photo only, specific", "", {"type": "event", "service": "photo", "hours": 3}),
    ("event video, far, drone, rush", "", {"type": "event", "service": "video", "hours": 5, "miles": 45, "drone": 2, "rush": True}),
    ("event both, 2 shooters, lead fee", "", {"type": "event", "service": "both", "hours": 4, "shooters": 2, "fee": 40}),
    ("event low budget (under 250)", "birthday party photographer under $200", {}),
    ("event budget too small for menu", "", {"type": "event", "service": "both", "hours": 5, "budget": 600}),
    ("event returning client", "", {"type": "event", "service": "photo", "hours": 2, "returning": True}),
    ("event prints", "", {"type": "event", "service": "photo", "hours": 3, "prints_cost": 80}),
    ("wedding peak, 180 guests, both", "", {"type": "wedding", "guests": 180, "date": "2027-04-17", "service": "both"}),
    ("wedding off-peak, 8 hours, far", "", {"type": "wedding", "guests": 90, "date": "2027-02-06", "hours": 8, "miles": 40}),
    ("wedding text, nikah", "nikah and walima video 2027-10-09 250 guests", {}),
    ("edit short x2 advanced rush", "", {"type": "edit", "item": "short", "count": 2, "complexity": "advanced", "rush": True}),
    ("edit text: 8 reels", "can you edit 8 reels from our footage", {}),
    ("edit long 14 min with photos", "", {"type": "edit", "item": "long", "minutes": 14, "complexity": "standard", "photos": 20}),
    ("real estate 4 listings", "realtor here, need photos for 4 listings a month", {}),
    ("real estate 7 listings far", "", {"type": "real_estate", "listings": 7, "miles": 35}),
    ("provider (dental)", "dental clinic in Frisco wants an intro video", {}),
    ("lawyer returning", "", {"type": "lawyer", "returning": True}),
    ("restaurant rush", "new restaurant opening, need content asap", {}),
    ("plan budget 800", "", {"type": "plan", "budget": 800}),
    ("plan budget 3500", "", {"type": "plan", "budget": 3500}),
    ("unclear type", "hi, what are your prices?", {}),
    ("bad number", "", {"type": "event", "hours": "lots"}),
]


def flags(fields):
    out = []
    for k, v in fields.items():
        flag = "--" + k.replace("_", "-")
        if v is True:
            out.append(flag)
        else:
            out += [flag, str(v)]
    return out


def main():
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    brain = sys.argv[1]
    script = os.path.join(brain, ".tools", "scripts", "systems", "quote.py")
    sha = subprocess.run(["git", "-C", brain, "rev-parse", "HEAD"], capture_output=True, text=True).stdout.strip()
    with open(os.path.join(brain, "Pricing", "price-book.json"), encoding="utf-8") as f:
        book = json.load(f)
    os.makedirs(OUT, exist_ok=True)
    with open(os.path.join(OUT, "price-book.json"), "w", encoding="utf-8") as f:
        json.dump({"brain_sha": sha, "book": book}, f, indent=1, ensure_ascii=False)
        f.write("\n")
    today = datetime.date.today().isoformat()
    cases = []
    for name, text, fields in CASES:
        args = ["python3", "-I", script] + ([text] if text else []) + flags(fields) + ["--json"]
        res = subprocess.run(args, capture_output=True, text=True, check=True)
        cases.append({"name": name, "text": text, "fields": fields, "today": today, "expected": json.loads(res.stdout)})
    with open(os.path.join(OUT, "cases.json"), "w", encoding="utf-8") as f:
        json.dump({"brain_sha": sha, "generated": today, "cases": cases}, f, indent=1, ensure_ascii=False)
        f.write("\n")
    print(f"{len(cases)} cases from quote.py at {sha[:7]}")


if __name__ == "__main__":
    main()
