import argparse
import json
import os
import sys
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed


def fetch_json(url: str) -> dict:
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=20) as r:
        return json.loads(r.read().decode("utf-8"))


def download_file(url: str, dst: str) -> bool:
    if os.path.exists(dst) and os.path.getsize(dst) > 0:
        return True
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            if r.status == 200:
                data = r.read()
                with open(dst, "wb") as f:
                    f.write(data)
                return True
    except Exception as exc:
        print(f"  fail {dst}: {exc}", flush=True)
    return False


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--subject", required=True, help="Subject code (e.g. 9701) or 'all'")
    parser.add_argument("--year", default="all", help="Year (e.g. 2025) or 'all'")
    parser.add_argument("--catalog", default="packs/catalog.json")
    parser.add_argument("--out", default="gh_images")
    parser.add_argument("--workers", type=int, default=8)
    args = parser.parse_args()

    with open(args.catalog, encoding="utf-8") as f:
        catalog = json.load(f)

    paper_codes: list[str] = []
    for subj in catalog.get("subjects", []):
        if args.subject != "all" and subj["subject_code"] != args.subject:
            continue
        if args.year == "all":
            paper_codes.extend(subj["full_pack"]["papers"])
        else:
            for yp in subj.get("year_packs", []):
                if str(yp["year"]) == str(args.year):
                    paper_codes.extend(yp["papers"])

    print(f"Selected {len(paper_codes)} papers (subject={args.subject}, year={args.year})", flush=True)
    total_saved = 0

    for idx, code in enumerate(paper_codes, 1):
        pdir = os.path.join(args.out, code)
        if os.path.isdir(pdir) and len(os.listdir(pdir)) >= 30:
            print(f"[{idx}/{len(paper_codes)}] Skip {code} (already synced)", flush=True)
            continue

        try:
            data = fetch_json(f"https://examable.org/api/mcq/questions?paper_code={code}&mode=exam")
        except Exception as exc:
            print(f"[{idx}/{len(paper_codes)}] {code} API error: {exc}", flush=True)
            time.sleep(1.0)
            continue

        tasks = []
        for item in data.get("items", []):
            url = item.get("question_image_url")
            qnum = item.get("question_number")
            if not url or qnum is None:
                continue
            full_url = url if url.startswith("http") else f"https://examable.org{url}"
            dst = os.path.join(pdir, f"{qnum}.png")
            tasks.append((full_url, dst))

        ok = 0
        with ThreadPoolExecutor(max_workers=args.workers) as pool:
            futs = [pool.submit(download_file, u, d) for u, d in tasks]
            for fut in as_completed(futs):
                if fut.result():
                    ok += 1

        total_saved += ok
        print(f"[{idx}/{len(paper_codes)}] {code}: {ok}/{len(tasks)} images saved", flush=True)
        time.sleep(0.25)

    print(f"DONE: {total_saved} images available across {len(paper_codes)} papers.", flush=True)


if __name__ == "__main__":
    main()
