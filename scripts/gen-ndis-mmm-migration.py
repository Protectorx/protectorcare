#!/usr/bin/env python3
"""Generate the NDIS remoteness data migration (postcode / locality -> Modified Monash Model 2023,
plus the NDIA's Isolated Towns Modification) from the official source files.

Usage:
    python -I scripts/gen-ndis-mmm-migration.py <poa_21-mmm_23.xlsx> <mmm23_sal21_poa21.xlsx> [out.sql]

The two workbooks are the Department of Health, Disability and Ageing's own MMM 2023 extracts on
data.gov.au (URLs below). They are not committed; download them, and this script refuses any file
whose SHA-256 differs from the one recorded here, so a regenerated migration always says exactly
which bytes it came from. To move to a newer release, update SOURCES (URL, SHA-256, retrieval date)
and re-run; review the diff of the generated migration like any other price change.

WHAT EACH SOURCE IS FOR
- POA_21 & MMM_23: every ABS 2021 Postal Area and each MMM 2023 category that falls inside it. A
  postcode that spans several categories (641 of 2,641 do; 160 of them span more than one NDIS
  price region) cannot be resolved by postcode alone.
- MMM23_SAL21_POA21: every ABS 2021 Suburb/Locality (SAL), its best-fit postal area and each MMM
  category inside it. This is what resolves "Broken Hill 2880" versus "Silverton 2880".

EFFECTIVE DATE (verified 20 Dec 2026 against the NDIA's own documents, not secondary sources)
- NDIS Pricing Arrangements and Price Limits 2025-26, Version 1.1 (released 14 October 2025,
  "Pricing Arrangements valid from 24 November 2025"), page 30, "Modified Monash Model":
  "From the 24 November 2025, the 2023 version of the MMM will be used by the NDIS."
  Secondary sources quoting 1 October or 31 October 2025 are wrong: 14 October 2025 is the release
  date of v1.1 and 24 November 2025 is the date it took effect. Before 24 November 2025 the NDIS used
  MMM 2019, which this migration does not load (a support delivered before that date resolves to
  'no_classification_for_date' and keeps the national cap until MMM 2019 is loaded).

ISOLATED TOWNS MODIFICATION (the NDIS-specific overrides)
- 24 Nov 2025 - 30 Jun 2026: NDIS Pricing Arrangements and Price Limits 2025-26 v1.1, page 31,
  table "Isolated Towns Modification" (24 rows; MMM rating -> NDIS MMM rating).
- From 1 Jul 2026: NDIS Pricing Schedule 2026-27, Part 3 "Isolated Towns Modification - Type 1",
  Table 58 (reclassified as Remote, MM 6) and Table 59 (reclassified as Very Remote, MM 7). The list
  is identical in the schedules effective 1 July 2026 (ndis.gov.au media/8704), 24 September 2026
  (media/8842), 1 December 2026 (media/8950) and the draft effective 1 January 2027 (media/9000).
  Against 2025-26 it adds Charters Towers and Columbia (4820), Stewarton (4702), Fimiston (6432),
  Brown Hill and Trafalgar (6431) and Parkeston (6434). Schedule 2026-27 Part 1, "Geographic
  location": the location is "the physical location where the service takes place, regardless of
  the participants' usual home address"; MM 1-5 national, MM 6 remote, MM 7 very remote, except the
  Part 3 locations, which take their listed rating "notwithstanding their MMM classification".
"""
import hashlib
import pathlib
import re
import sys

import openpyxl

VERSION = "MMM 2023"
EFFECTIVE_FROM = "2025-11-24"
RETRIEVED = "2026-12-20"

SOURCES = {
    "poa": {
        "title": "Postal Areas (2021) by Modified Monash Model (2023), Department of Health, Disability and Ageing",
        "url": "https://data.gov.au/data/dataset/9c4e8fab-e9c3-4728-80a8-e59643f258a5/resource/"
               "04ed31ba-d48b-437c-9279-f4b788b9dd90/download/poa_21-mmm_23.xlsx",
        "sha256": "5fb354621cc54f8961dac74d09fb52583b9bd210282d94d9e433ae7128921673",
        "published": "2025-11-05",
    },
    "sal": {
        "title": "Suburbs and Localities (SAL) 2021 - Postal Areas (POA) 2021 - Modified Monash Model 2023, "
                 "Department of Health, Disability and Ageing",
        "url": "https://data.gov.au/data/dataset/f50d81d1-59e0-417f-858b-808ca5550cdd/resource/"
               "2fcfd12a-2aef-49b1-a4b6-650ea5a85197/download/mmm23_sal21_poa21.xlsx",
        "sha256": "1d28d596c30f891c448674d2658dceab403b8cec58371beaa13529ede1d5d218",
        "published": "2025-11-05",
    },
}

EFFECTIVE_SOURCE = ("NDIS Pricing Arrangements and Price Limits 2025-26 v1.1 (released 14 Oct 2025, valid from "
                    "24 Nov 2025), p.30: \"From the 24 November 2025, the 2023 version of the MMM will be used by "
                    "the NDIS.\" https://www.ndis.gov.au/media/8096/download")

PAPL_2025_26 = ("NDIS Pricing Arrangements and Price Limits 2025-26 v1.1, p.31, Isolated Towns Modification "
                "(https://www.ndis.gov.au/media/8096/download)")
SCHEDULE_2026_27 = ("NDIS Pricing Schedule 2026-27, Part 3 Isolated Towns Modification - Type 1, Tables 58-59; "
                    "same list effective 1 Jul 2026 (media/8704), 24 Sep 2026 (media/8842), 1 Dec 2026 "
                    "(media/8950) and in the draft effective 1 Jan 2027 (media/9000)")

# (state, postcode, enclave, [locality names as published], NDIS MMM rating)
ISOLATED_TOWNS_2025_26 = [
    ("NSW", "2715", "Balranald", ["Balranald"], 6),
    ("NSW", "2880", "Broken Hill", ["Broken Hill"], 6),
    ("NSW", "2711", "Hay", ["Hay", "Hay South"], 6),
    ("NSW", "2824", "Ravenswood/Warren", ["Ravenswood", "Warren"], 6),
    ("QLD", "4849", "Cardwell", ["Cardwell"], 6),
    ("QLD", "4820", "Charters Towers", ["Queenton", "Charters Towers City", "Alabama Hill", "Breddan", "Broughton",
                                        "Grand Secret", "Millchester", "Mosman Park", "Richmond Hill",
                                        "Southern Cross", "Toll", "Towers Hill"], 6),
    ("QLD", "4745", "Dysart", ["Dysart"], 6),
    ("QLD", "4702", "Emerald", ["Bluff", "Comet", "Jellinbah"], 6),
    ("QLD", "4717", "Emerald", ["Blackwater"], 6),
    ("QLD", "4720", "Emerald", ["Emerald"], 6),
    ("QLD", "4741", "Moranbah", ["Coppabella"], 6),
    ("QLD", "4744", "Moranbah", ["Moranbah"], 6),
    ("QLD", "4455", "Roma", ["Roma"], 6),
    ("WA", "6528", "Greater Geraldton", ["Mount Hill", "South Greenough", "Walkaway"], 6),
    ("WA", "6530", "Greater Geraldton", ["Beachlands", "Beresford", "Bluff Point", "Geraldton", "Geraldton Dc",
                                         "Karloo", "Mahomets Flats", "Meru", "Moresby", "Mount Tarcoola",
                                         "Rangeway", "Spalding", "Strathalbyn", "Sunset Beach", "Tarcoola Beach",
                                         "Utakarra", "Waggrakine", "Wandina", "Webberton", "West End",
                                         "Wonthella", "Woorree"], 6),
    ("WA", "6532", "Greater Geraldton", ["Bootenal", "Bringo", "Buller", "Burma Road", "Cape Burney", "Deepdale",
                                         "Drummond Cove", "Durawah", "East Chapman", "Ellendale", "Eradu",
                                         "Eradu South", "Georgina", "Glenfield", "Greenough", "Howatharra",
                                         "Kojarena", "Minnenooka", "Moonyoonooka", "Mount Erin", "Nanson",
                                         "Narngulu", "Narra Tarra", "North Eradu", "Northern Gully", "Oakajee",
                                         "Rudds Gully", "Sandsprings", "Tibradden", "Valentine", "White Peak",
                                         "Wicherina", "Wicherina South", "Yetna"], 6),
    ("WA", "6535", "Greater Geraldton", ["Alma", "Bowes", "East Bowes", "Isseka", "Northampton"], 6),
    ("WA", "6525", "Irwin", ["Allanooka", "Arrowsmith", "Bookara", "Bonniefield", "Dongara", "Irwin", "Milo",
                             "Mount Adams", "Mount Horner", "Port Denison", "Springfield", "Yardarino"], 6),
    ("WA", "6522", "Mingenew", ["Bundanoon", "Holmwood", "Ikewa", "Lockier", "Mingenew", "Mooriary", "Mount Budd",
                                "Nangetty", "Yandanooka", "Yarragadee"], 6),
    ("WA", "6442", "Kambalda", ["Kambalda West", "Kambalda East"], 6),
    ("WA", "6430", "Kalgoorlie", ["Broadwood", "Hannans", "Kalgoorlie", "Karlkurla", "Lamington", "Mullingar",
                                  "Piccadilly", "Somerville", "South Kalgoorlie", "West Kalgoorlie",
                                  "West Lamington", "Williamstown"], 6),
    ("WA", "6432", "Kalgoorlie", ["Boulder", "South Boulder", "Victory Heights"], 6),
    ("WA", "6415", "Merredin", ["Merredin"], 6),
    ("NT", "0822", "Gunbalanya", ["Gunbalanya"], 7),
]

ISOLATED_TOWNS_2026_27 = [
    ("NSW", "2715", "Balranald", ["Balranald"], 6),
    ("NSW", "2880", "Broken Hill", ["Broken Hill"], 6),
    ("NSW", "2711", "Hay", ["Hay", "Hay South"], 6),
    ("NSW", "2824", "Ravenswood Warren", ["Ravenswood", "Warren"], 6),
    ("QLD", "4849", "Cardwell", ["Cardwell"], 6),
    ("QLD", "4820", "Charters Towers", ["Alabama Hill", "Breddan", "Broughton", "Charters Towers",
                                        "Charters Towers City", "Columbia", "Grand Secret", "Millchester",
                                        "Mosman Park", "Queenton", "Richmond Hill", "Southern Cross", "Toll",
                                        "Towers Hill"], 6),
    ("QLD", "4745", "Dysart", ["Dysart"], 6),
    ("QLD", "4702", "Emerald", ["Bluff", "Comet", "Jellinbah", "Stewarton"], 6),
    ("QLD", "4717", "Emerald", ["Blackwater"], 6),
    ("QLD", "4720", "Emerald", ["Emerald"], 6),
    ("QLD", "4741", "Moranbah", ["Coppabella"], 6),
    ("QLD", "4744", "Moranbah", ["Moranbah"], 6),
    ("QLD", "4455", "Roma", ["Roma"], 6),
    ("WA", "6528", "Greater Geraldton", ["Mount Hill", "South Greenough", "Walkaway"], 6),
    ("WA", "6530", "Greater Geraldton", ["Beachlands", "Beresford", "Bluff Point", "Geraldton", "Karloo",
                                         "Mahoments Flat", "Meru", "Moresby", "Mount Tarcoola", "Rangeway",
                                         "Spalding", "Strathalbyn", "Sunset Beach", "Tarcoola Beach", "Utakarra",
                                         "Waggakrine", "Wandina", "Webberton", "West End", "Wonthella",
                                         "Woorree"], 6),
    ("WA", "6532", "Greater Geraldton", ["Bootenal", "Bringo", "Buller", "Burma Road", "Cape Burney", "Deepdale",
                                         "Drummond Cove", "Durawah", "East Chapman", "Ellendale", "Eradu",
                                         "Eradu South", "Georgina", "Glenfield", "Greenough", "Howathara",
                                         "Kojarena", "Minnenooka", "Mooyoonooka", "Mount Erin", "Nanson",
                                         "Narngulu", "Narra Tarra", "North Eradu", "Northern Gully", "Oakajee",
                                         "Rudds Gully", "Sandsprings", "Tibradden", "Valentine", "White Peak",
                                         "Wicherina", "Wicherina South", "Yetna"], 6),
    ("WA", "6535", "Greater Geraldton", ["Alma", "Bowes", "East Bowes", "Isseka", "Northampton"], 6),
    ("WA", "6525", "Irwin", ["Allanooka", "Arrowsmith", "Bonniefield", "Bookara", "Dongara", "Irwin", "Milo",
                             "Mount Adams", "Mount Horner", "Port Denison", "Springfield", "Yardarino"], 6),
    ("WA", "6430", "Kalgoorlie", ["Broadwood", "Hannans", "Kalgoorlie", "Kalkurla", "Lamington", "Mullingar",
                                  "Piccadilly", "Somerville", "South Kalgoorlie", "West Kalgoorlie",
                                  "West Lamington", "Williamstown"], 6),
    ("WA", "6432", "Kalgoorlie", ["Boulder", "Fimiston", "South Boulder", "Victory Heights"], 6),
    ("WA", "6431", "Kalgoorlie", ["Brown Hill", "Trafalgar"], 6),
    ("WA", "6434", "Kalgoorlie", ["Parkeston"], 6),
    ("WA", "6442", "Kambalda", ["Kambalda West", "Kambalda East"], 6),
    ("WA", "6415", "Merredin", ["Merredin"], 6),
    ("WA", "6522", "Mingenew", ["Bundanoon", "Holmwood", "Ikewa", "Lockier", "Mingenew", "Mooriary", "Mount Budd",
                                "Nangetty", "Yandanooka", "Yarragadee"], 6),
    ("NT", "0822", "Gunbalanya", ["Gunbalanya"], 7),
]

# Names the schedules print that are not the ABS spelling of the locality. The override is stored
# under the ABS name (what an address will carry); `published_as` keeps the schedule's text.
PUBLISHED_TYPOS = {
    "Mahoments Flat": "Mahomets Flats",
    "Waggakrine": "Waggrakine",
    "Howathara": "Howatharra",
    "Mooyoonooka": "Moonyoonooka",
    "Kalkurla": "Karlkurla",
}
# Listed names that are not ABS 2021 localities (a postal name, a delivery centre, or a Geraldton
# suburb that has no SAL of its own in ABS 2021). They are kept, since an address may use them, but
# cannot be checked against the ABS file.
NOT_AN_ABS_LOCALITY = {("4820", "Charters Towers"), ("6530", "Geraldton Dc"), ("6532", "Valentine")}

STATES = {
    "New South Wales": "NSW", "Victoria": "VIC", "Queensland": "QLD", "South Australia": "SA",
    "Western Australia": "WA", "Tasmania": "TAS", "Northern Territory": "NT",
    "Australian Capital Territory": "ACT", "Other Territories": "OT",
}


def locality_key(name):
    """Mirror of public.ndis_locality_key(): drop a trailing "(...)" qualifier, lower-case, keep
    letters and digits, collapse spaces, and spell a leading or inner "mt" as "mount"."""
    k = re.sub(r"\s*\([^)]*\)\s*$", "", name or "").lower()
    k = re.sub(r"[^a-z0-9]+", " ", k).strip()
    k = re.sub(r"(^| )mt( |$)", r"\1mount\2", k)
    return k


def sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def q(s):
    return "'" + str(s).replace("'", "''") + "'"


def read_rows(path, header):
    ws = openpyxl.load_workbook(path, read_only=True, data_only=True).worksheets[0]
    rows, seen_header = [], False
    for r in ws.iter_rows(values_only=True):
        cells = list(r[1:])
        if not seen_header:
            seen_header = [str(c).strip() if c is not None else None for c in cells[:len(header)]] == header
            continue
        if cells[0] is None:
            continue
        rows.append(cells)
    if not seen_header:
        sys.exit(f"{path}: header {header} not found; the file layout changed")
    return rows


def main():
    if len(sys.argv) < 3:
        sys.exit(__doc__)
    poa_path, sal_path = sys.argv[1], sys.argv[2]
    root = pathlib.Path(__file__).resolve().parents[1]
    out = pathlib.Path(sys.argv[3]) if len(sys.argv) > 3 else \
        root / "supabase" / "migrations" / "20261220100100_ndis_mmm_2023_data.sql"

    for key, path in (("poa", poa_path), ("sal", sal_path)):
        got = sha256(path)
        if got != SOURCES[key]["sha256"]:
            sys.exit(f"{path}: SHA-256 {got} is not the recorded source {SOURCES[key]['sha256']} "
                     f"({SOURCES[key]['url']}). Update SOURCES deliberately if this is a new release.")

    poa = {}
    for pc, _area, mmm, _marea in (r[:4] for r in read_rows(poa_path, ["POA 2021 Code", "POA 2021 Area (km2)",
                                                                       "MMM 2023", "MMM 2023 Area in POA 2021 (km2)"])):
        pc, mmm = "%04d" % int(pc), int(mmm)
        if not 1 <= mmm <= 7:
            sys.exit(f"POA {pc}: MMM {mmm} out of range")
        poa.setdefault(pc, set()).add(mmm)

    sal = {}
    for code, name, _area, pc, mmm, _marea, state in (r[:7] for r in read_rows(sal_path, [
            "SAL 2021 Code", "SAL 2021 Name", "SAL 2021 Area (km2)", "POA 2021 Code", "MMM 2023",
            "MMM 2023 Area in SAL 2021 (km2)", "State"])):
        pc, mmm = "%04d" % int(pc), int(mmm)
        if not 1 <= mmm <= 7:
            sys.exit(f"SAL {name}: MMM {mmm} out of range")
        if state not in STATES:
            sys.exit(f"SAL {name}: unknown state {state!r}")
        entry = sal.setdefault(int(code), {"name": str(name).strip(), "pc": pc, "state": STATES[state], "mmm": set()})
        if entry["pc"] != pc or entry["name"] != str(name).strip():
            sys.exit(f"SAL {code} appears with two postcodes or names")
        entry["mmm"].add(mmm)

    names = [e["name"] for e in sal.values()]
    if len(names) != len(set(names)):
        sys.exit("SAL names are not unique; the locality table's key would collide")
    by_pc_key = {}
    for e in sal.values():
        by_pc_key.setdefault((e["pc"], locality_key(e["name"])), []).append(e)

    problems = []

    def overrides(table, eff_from, eff_to, source):
        rows = []
        for state, pc, enclave, locs, rating in table:
            if rating not in (6, 7):
                sys.exit(f"{enclave}: rating {rating} is not a remote rating")
            for published in locs:
                abs_name = PUBLISHED_TYPOS.get(published, published)
                if (pc, published) not in NOT_AN_ABS_LOCALITY:
                    hits = by_pc_key.get((pc, locality_key(abs_name)), [])
                    if len(hits) != 1:
                        problems.append(f"isolated town {published!r} ({pc}) does not match exactly one ABS "
                                        f"locality in that postcode ({len(hits)}); add it to PUBLISHED_TYPOS or "
                                        f"NOT_AN_ABS_LOCALITY")
                    elif hits[0]["state"] != state:
                        problems.append(f"isolated town {published!r} ({pc}): state {state} but ABS says "
                                        f"{hits[0]['state']}")
                rows.append((pc, abs_name, state, enclave, rating,
                             published if published != abs_name else None, eff_from, eff_to, source))
        keys = [(r[0], locality_key(r[1])) for r in rows]
        if len(keys) != len(set(keys)):
            sys.exit(f"duplicate isolated town in {source}")
        return rows

    town_rows = overrides(ISOLATED_TOWNS_2025_26, EFFECTIVE_FROM, "2026-06-30", PAPL_2025_26) + \
        overrides(ISOLATED_TOWNS_2026_27, "2026-07-01", None, SCHEDULE_2026_27)
    if problems:
        sys.exit("\n".join(sorted(set(problems))))

    n_poa = sum(len(v) for v in poa.values())
    n_sal = sum(len(e["mmm"]) for e in sal.values())
    multi_region = sum(1 for v in poa.values()
                       if len({("national" if m <= 5 else "remote" if m == 6 else "very_remote") for m in v}) > 1)

    lines = []
    w = lines.append
    w("-- GENERATED by scripts/gen-ndis-mmm-migration.py: do not edit by hand. Re-run the script instead.")
    w("--")
    w("-- NDIS remoteness reference data: Modified Monash Model 2023 by postcode and by locality, and the")
    w("-- NDIA's Isolated Towns Modification. Schema and lookups: 20261220100000_ndis_pricing_region.sql.")
    w("--")
    w(f"-- Classification {VERSION}, used by the NDIS from {EFFECTIVE_FROM}:")
    w(f"--   {EFFECTIVE_SOURCE}")
    w("--   (Secondary sources giving 1 Oct or 31 Oct 2025 are wrong; 14 Oct 2025 is v1.1's release date.)")
    for key in ("poa", "sal"):
        s = SOURCES[key]
        w(f"-- Source ({key}): {s['title']}, published {s['published']}, retrieved {RETRIEVED}")
        w(f"--   {s['url']}")
        w(f"--   SHA-256 {s['sha256']}")
    w(f"-- Postal areas: {len(poa)} postcodes, {n_poa} (postcode, MMM) rows; {multi_region} postcodes span")
    w("--   more than one NDIS price region, so the locality decides those.")
    w(f"-- Localities: {len(sal)} ABS 2021 suburbs/localities, {n_sal} (locality, MMM) rows.")
    w(f"-- Isolated towns: {len(town_rows)} (postcode, locality) rows across two effective periods.")
    w("")
    w("begin;")
    w("")
    w("delete from ndis.remoteness_overrides;")
    w(f"delete from ndis.mmm_classifications where version = {q(VERSION)};")
    w("")
    w("insert into ndis.mmm_classifications (version, effective_from, effective_to, source, source_url, notes) values")
    w(f"  ({q(VERSION)}, date {q(EFFECTIVE_FROM)}, null,")
    w(f"   {q(SOURCES['poa']['title'] + '; ' + SOURCES['sal']['title'])},")
    w(f"   {q(SOURCES['poa']['url'] + ' ; ' + SOURCES['sal']['url'])},")
    w(f"   {q('Effective date: ' + EFFECTIVE_SOURCE + ' SHA-256 poa ' + SOURCES['poa']['sha256'] + ', sal ' + SOURCES['sal']['sha256'] + '; retrieved ' + RETRIEVED + '.')});")
    w("")
    w("insert into ndis.mmm_postcodes (version, postcode, mmm)")
    w(f"select {q(VERSION)}, v.postcode, v.mmm from (values")
    vals = [f"({q(pc)},{m})" for pc in sorted(poa) for m in sorted(poa[pc])]
    w(",\n".join(vals))
    w(") v(postcode, mmm);")
    w("")
    w("insert into ndis.mmm_localities (version, locality, postcode, state, mmm)")
    w(f"select {q(VERSION)}, v.locality, v.postcode, v.state, v.mmm from (values")
    vals = [f"({q(e['name'])},{q(e['pc'])},{q(e['state'])},{m})"
            for _code, e in sorted(sal.items()) for m in sorted(e["mmm"])]
    w(",\n".join(vals))
    w(") v(locality, postcode, state, mmm);")
    w("")
    periods = []
    for row in town_rows:
        if (row[6], row[7], row[8]) not in periods:
            periods.append((row[6], row[7], row[8]))
    for f, t, src in periods:
        w(f"-- Isolated towns effective {f} to {t or 'open-ended'}: {src}")
        w("insert into ndis.remoteness_overrides")
        w("  (postcode, locality, state, enclave, ndis_mmm, published_as, effective_from, effective_to, source)")
        w(f"select v.postcode, v.locality, v.state, v.enclave, v.ndis_mmm, v.published_as, date {q(f)}, "
          f"{('date ' + q(t)) if t else 'null::date'}, {q(src)} from (values")
        vals = [f"({q(pc)},{q(name)},{q(st)},{q(enc)},{rating},{q(pub) if pub else 'null'})"
                for pc, name, st, enc, rating, pub, rf, rt, rsrc in town_rows if (rf, rt, rsrc) == (f, t, src)]
        w(",\n".join(vals))
        w(") v(postcode, locality, state, enclave, ndis_mmm, published_as);")
        w("")
    w("-- The load proves itself: counts match the source files, every isolated town that is an ABS")
    w("-- locality is found in its postcode, and the anchor cases resolve as the NDIA says.")
    w("do $$")
    w("declare r record;")
    w("begin")
    w(f"  if (select count(*) from ndis.mmm_postcodes where version = {q(VERSION)}) <> {n_poa} then")
    w("    raise exception 'mmm_postcodes row count does not match the source file';")
    w("  end if;")
    w(f"  if (select count(*) from ndis.mmm_localities where version = {q(VERSION)}) <> {n_sal} then")
    w("    raise exception 'mmm_localities row count does not match the source file';")
    w("  end if;")
    w("  if exists (")
    w("    select 1 from ndis.remoteness_overrides o")
    w("     where (o.postcode, o.locality) not in (" + ", ".join(f"({q(p)}, {q(n)})" for p, n in sorted(NOT_AN_ABS_LOCALITY)) + ")")
    w("       and not exists (select 1 from ndis.mmm_localities l")
    w(f"                        where l.version = {q(VERSION)} and l.postcode = o.postcode and l.locality_key = o.locality_key)")
    w("  ) then")
    w("    raise exception 'an isolated town does not match an ABS locality in its postcode';")
    w("  end if;")
    w("  for r in select * from (values")
    w("      ('2000', 'Sydney',      date '2026-12-01', 'national',    1::smallint),")
    w("      ('2880', 'Broken Hill', date '2026-12-01', 'remote',      6::smallint),")
    w("      ('2880', 'Broken Hill', date '2025-12-01', 'remote',      6::smallint),")
    w("      ('0822', 'Gunbalanya',  date '2026-12-01', 'very_remote', 7::smallint),")
    w("      ('6770', 'Halls Creek', date '2026-12-01', 'very_remote', 7::smallint),")
    w("      ('4825', 'Mount Isa',   date '2026-12-01', 'remote',      6::smallint),")
    w("      ('6434', 'Parkeston',   date '2026-07-01', 'remote',      6::smallint)")
    w("    ) v(pc, loc, d, want, want_mmm)")
    w("  loop")
    w("    if not exists (select 1 from public.ndis_remoteness(r.pc, r.loc, r.d) x")
    w("                    where x.region = r.want and x.ndis_mmm = r.want_mmm) then")
    w("      raise exception 'remoteness self-check failed for % %', r.loc, r.pc;")
    w("    end if;")
    w("  end loop;")
    w("end $$;")
    w("")
    w("commit;")
    out.write_text("\n".join(lines) + "\n", encoding="utf-8", newline="\n")
    print(f"wrote {out} ({out.stat().st_size} bytes): {n_poa} postcode rows, {n_sal} locality rows, "
          f"{len(town_rows)} isolated-town rows")


if __name__ == "__main__":
    main()
