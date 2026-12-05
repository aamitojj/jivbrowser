#!/usr/bin/env python3
"""Convert /workspace/visa_research (CSV + form-guide DOCX) into a bundled knowledge base.

Output:
  kb/knowledge.json   - everything, machine-readable (loaded by the app)
  kb/md/*.md          - one markdown file per form guide + country tables (human-readable)
"""
import csv, json, os, re, sys, datetime
import docx

SRC = os.environ.get("VISA_RESEARCH_DIR", "/workspace/visa_research")
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "kb")


def read_csv(name):
    with open(os.path.join(SRC, name), newline="", encoding="utf-8") as f:
        return [{k.strip(): (v or "").strip() for k, v in row.items()} for row in csv.DictReader(f)]


def table_rows(t):
    rows = [[c.text.strip() for c in r.cells] for r in t.rows]
    if not rows:
        return []
    head = rows[0]
    return [dict(zip(head, r)) for r in rows[1:]]


def parse_guide(path):
    d = docx.Document(path)
    guide = {"file": os.path.basename(path), "title": "", "meta": [], "sections": []}
    cur = None
    for p in d.paragraphs:
        txt = p.text.strip()
        if not txt:
            continue
        style = p.style.name
        if style == "Title":
            guide["title"] = txt
        elif style.startswith("Heading"):
            cur = {"heading": txt, "items": []}
            guide["sections"].append(cur)
        elif cur is None:
            guide["meta"].append(txt)
        else:
            cur["items"].append(txt)
    guide["tables"] = [table_rows(t) for t in d.tables]
    # convenience: overview (Item/Details) + field table
    guide["overview"] = {}
    guide["fields"] = []
    for t in guide["tables"]:
        if t and "Item" in t[0] and "Details" in t[0]:
            guide["overview"] = {r["Item"]: r["Details"] for r in t}
        elif t and "Field" in t[0]:
            guide["fields"] = t
    name = os.path.basename(path).replace("_tourist_visa_form_guide.docx", "")
    guide["key"] = name
    # official portal domains for anti-phishing hints
    portal = guide["overview"].get("Official portal", "")
    guide["officialDomains"] = sorted(set(re.findall(r"https?://([^/\s;,)]+)", portal)))
    return guide


def guide_md(g):
    out = [f"# {g['title']}", ""] + [f"_{m}_" for m in g["meta"]] + [""]
    if g["overview"]:
        out += ["## Overview", ""] + [f"- **{k}**: {v}" for k, v in g["overview"].items()] + [""]
    for s in g["sections"]:
        out += [f"## {s['heading']}", ""]
        out += [f"- {i}" for i in s["items"]]
        if s["heading"].lower().startswith("3.") and g["fields"]:
            for f in g["fields"]:
                out.append(f"- **{f.get('Section','')} / {f.get('Field','')}**: {f.get('What to enter','')}"
                           + (f" Format: {f['Format / example']}." if f.get('Format / example') else "")
                           + (f" Tip: {f['Tips / common mistakes']}" if f.get('Tips / common mistakes') else "")
                           + (f" [{f.get('Type','')}]" if f.get('Type') else ""))
        out.append("")
    return "\n".join(out)


def main():
    countries = read_csv("visa_types_by_country.csv")
    documents = read_csv("visa_documents.csv")
    forms_dir = os.path.join(SRC, "forms")
    guides, index = [], None
    for fn in sorted(os.listdir(forms_dir)):
        if not fn.endswith(".docx"):
            continue
        g = parse_guide(os.path.join(forms_dir, fn))
        if fn.startswith("00_INDEX"):
            index = g
        else:
            guides.append(g)
    scam = []
    if index:
        for s in index["sections"]:
            if "scam" in s["heading"].lower():
                scam = s["items"]
    lookalike = []
    for line in scam:
        if "look-alike domains" in line.lower():
            lookalike = [x.strip(" .") for x in re.split(r",|include", line.split("include", 1)[-1]) if "." in x]
    kb = {
        "builtAt": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "source": "visa_research (visa_types_by_country.csv, visa_documents.csv, forms/*.docx)",
        "disclaimer": "Research snapshot. Rules and fees change; always confirm on the official portal before applying.",
        "countries": countries,
        "documents": documents,
        "formGuides": guides,
        "scamWarnings": scam,
        "lookalikeDomains": lookalike,
    }
    os.makedirs(os.path.join(OUT, "md"), exist_ok=True)
    with open(os.path.join(OUT, "knowledge.json"), "w", encoding="utf-8") as f:
        json.dump(kb, f, ensure_ascii=False, indent=1)
    for g in guides:
        with open(os.path.join(OUT, "md", f"{g['key']}.md"), "w", encoding="utf-8") as f:
            f.write(guide_md(g))
    with open(os.path.join(OUT, "md", "00_INDEX.md"), "w", encoding="utf-8") as f:
        f.write("# Visa knowledge base index\n\n" + kb["disclaimer"] + "\n\n## Form guides\n\n"
                + "\n".join(f"- [{g['title']}]({g['key']}.md)" for g in guides)
                + "\n\n## Scam warnings\n\n" + "\n".join(f"- {s}" for s in scam)
                + f"\n\n## Tables\n\n- {len(countries)} countries (visa types) and {len(documents)} document-requirement rows are in knowledge.json\n")
    print(f"countries={len(countries)} documents={len(documents)} guides={len(guides)} lookalike={len(lookalike)}")


if __name__ == "__main__":
    sys.exit(main())
