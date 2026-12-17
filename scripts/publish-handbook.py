"""Validate the progress record, then atomically publish each allowed file."""
import argparse
from datetime import datetime
import json
import os
from pathlib import Path
import tempfile

def write(path, content):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as f:
        f.write(content)
    os.replace(f.name, path)

def check(condition, explanation):
    if not condition:
        raise ValueError(explanation)

def validate(data):
    refs = set()
    for key, group in (("goals","requirements"),("checks","checks"),("plan","milestones")):
        items = data[group]
        check(len({v["id"] for v in items}) == len(items), "Duplicate IDs in " + group)
        for item in items:
            check(item["state"] in ("verified","partial","blocked","planned"), item["id"])
            check(all(item.get(k) for k in ("title","evidence","accept")), item["id"])
            refs.add(key + "/" + item["id"])
    check([v["id"] for v in data["requirements"]] == [f"FR-{i:03}" for i in range(1,41)], "Expected FR-001 through FR-040")
    for i, item in enumerate(data["requirements"], 1):
        priority = "P0" if i<=23 else "P1" if i<=34 else "P2"
        check(item["scope"].startswith(priority), "Wrong priority for " + item["id"])
        if item.get("check"):
            check("checks/"+item["check"] in refs, item["id"])
    changes = data["changes"]
    check(changes and len({v["id"] for v in changes}) == len(changes), "Missing or duplicate changes")
    last = None
    for event in changes:
        at = datetime.fromisoformat(event["at"])
        check(at.tzinfo and (last is None or at<=last), "Order changes newest first")
        last = at
        check(event["title"] and event["note"] and event["refs"] and set(event["refs"])<=refs,event["id"])

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("docs",nargs="?",type=Path,default=Path(__file__).resolve().parents[1]/"docs/progress")
    parser.add_argument("--title")
    parser.add_argument("--note")
    parser.add_argument("--ref",action="append",default=[])
    parser.add_argument("--check",action="store_true")
    args = parser.parse_args()
    docs=args.docs
    files=("status.json","style.css","site.js","index.html")
    for name in files:
        source=docs/name
        check(source.is_file() and not source.is_symlink(),name)
    data=json.loads((docs/"status.json").read_bytes())
    now=datetime.now().astimezone()
    if args.title or args.note or args.ref:
        check(args.title and args.note and args.ref, "Supply title, note and at least one reference")
        data["changes"].insert(0,dict(id=now.strftime("%Y%m%d-%H%M%S"),at=now.isoformat(timespec="seconds"),
            title=args.title,note=args.note,refs=args.ref))
    validate(data)
    if args.check:
        print("Valid progress record")
        return
    site=Path.home()/".local/share/sudoloco/handbook"
    site.mkdir(mode=0o700,parents=True,exist_ok=True)
    previous=site/"status.json"
    if previous.is_file():
        old=json.loads(previous.read_bytes())
        history=old.get("changes",[])
        if history:
            check(all(any(x['id']==v['id'] for x in data['changes']) for v in history),"Missing published history")
            changed=any(old.get(k)!=data[k] for k in ("requirements","milestones","checks"))
            check(not changed or history[0]["id"]!=data["changes"][0]["id"],"Add a change entry for new progress")
    data.update(updated=now.date().isoformat(),publishedAt=now.isoformat(timespec="seconds"))
    write(docs/"status.json",(json.dumps(data,indent=2,ensure_ascii=False)+"\n").encode())
    for name in files:
        write(site/name,(docs/name).read_bytes())
    print("Published",data["publishedAt"],"·",len(data["requirements"]),"requirements ·",len(data["checks"]),"checks")

if __name__=="__main__":
    main()
