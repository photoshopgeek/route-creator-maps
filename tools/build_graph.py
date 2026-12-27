"""Build the app's walking graph from an OpenStreetMap extract.

    python3 tools/build_graph.py data/nfw.osm.pbf out/nfw.graph

The app routes on this graph itself (no GraphHopper on the phone: its custom models
compile Java bytecode at run time, which Android can't load). The file is small,
little-endian and read straight into arrays:

    magic "RCG1", int32 version=1, nodes, edges, geometry points, names
    nodes:  int32 lat[], int32 lon[]               (microdegrees)
    edges:  int32 from[], int32 to[], float32 length_m[], int8 class[], int8 flags[],
            int32 name[] (-1 = none), int32 geom_start[edges + 1]
    geom:   int32 lat[], int32 lon[]                (points between an edge's two nodes)
    names:  per name: uint16 byte length, UTF-8 bytes

Classes and flags must match Graph.kt.
"""
import math
import os
import struct
import sys
from collections import defaultdict

import osmium

CLASSES = ["footway", "path", "track", "cycleway", "pedestrian", "steps", "residential", "living_street",
           "service", "unclassified", "tertiary", "secondary", "primary", "trunk", "bridleway", "road"]
CLASS_ID = {c: i for i, c in enumerate(CLASSES)}
LINKS = {"tertiary_link": "tertiary", "secondary_link": "secondary", "primary_link": "primary",
         "trunk_link": "trunk", "sidewalk": "footway", "crossing": "footway"}
FLAG_SIDEWALK = 1  # a road mapped with a sidewalk on it
FLAG_UNPAVED = 2
FLAG_LIT = 4
FLAG_DEADEND = 8  # off the graph's 2-core: a cul-de-sac, a spur trail, a lot (Ryan, 12/17: no juts)
FLAG_LOT = 16     # a parking aisle: kept (a trailhead may be reached through one) but costly
FLAG_PRIVATE = 32  # a private street or path: a gated neighbourhood (Ryan, 12/17), runnable but not filler
FLAG_BRIDGE = 64  # on a bridge: the hills profile goes straight across, not down to the creek (Ryan, 12/27)
# Gated neighbourhoods are mapped access=private; the people who live there run on them, so those stay in.
PRIVATE_OK = {"residential", "living_street", "unclassified", "footway", "path", "pedestrian", "cycleway"}
DROP_SERVICE = {"driveway", "drive-through", "drive_through", "emergency_access"}
UNPAVED = {"unpaved", "gravel", "fine_gravel", "dirt", "earth", "ground", "grass", "sand", "mud",
           "compacted", "woodchips", "pebblestone"}
NO = {"no", "private"}


# Street names to print the tags of, to check how a place is mapped (e.g. DEBUG_NAMES="San Francisco Trail").
DEBUG_NAMES = {n.strip() for n in os.environ.get("DEBUG_NAMES", "").split(",") if n.strip()}
# A box (w,s,e,n) to report on: every highway way in it, kept or dropped and why (e.g. a trail system missing).
DEBUG_BBOX = [float(v) for v in os.environ.get("DEBUG_BBOX", "").split(",") if v.strip()] or None
DEBUG_SEEN = defaultdict(int)


def in_debug_box(lat, lon):
    return DEBUG_BBOX is not None and DEBUG_BBOX[0] <= lon <= DEBUG_BBOX[2] and DEBUG_BBOX[1] <= lat <= DEBUG_BBOX[3]


def walkable(tags):
    hw = tags.get("highway")
    if not hw:
        return None
    if hw in ("footway",) and tags.get("footway") in ("sidewalk", "crossing"):
        cls = "footway"
    else:
        cls = LINKS.get(hw, hw)
    if cls not in CLASS_ID:
        return None
    foot = tags.get("foot")
    if foot in NO:
        return None
    if tags.get("access") in NO and foot not in ("yes", "designated", "permissive") and cls not in PRIVATE_OK:
        return None
    if tags.get("area") == "yes":
        # Area outlines (plazas, lots) become rings the route would lap.
        return None
    if cls == "service" and tags.get("service") in DROP_SERVICE and foot not in ("yes", "designated"):
        return None
    if tags.get("footway") == "access_aisle" and foot not in ("yes", "designated"):
        return None
    return cls


TRAIL_NAME = ("trail", "greenway", "nature", "loop")


class Parks(osmium.SimpleHandler):
    """Park and nature-reserve outlines, so a footpath inside one counts as a trail, not a sidewalk.

    Park paths are often mapped highway=footway like a sidewalk (Ryan, 12/17: Eagle Mountain's trail
    loops came out as streets). Rings are bucketed on a 0.01 degree grid for the point-in-park test."""

    CELL = 0.01

    def __init__(self):
        super().__init__()
        self.rings = []
        self.grid = defaultdict(list)

    def area(self, a):
        t = a.tags
        if t.get("leisure") not in ("park", "nature_reserve") and \
                t.get("boundary") not in ("protected_area", "national_park"):
            return
        try:
            for outer in a.outer_rings():
                ring = [(n.lat, n.lon) for n in outer]
                if len(ring) < 4:
                    continue
                k = len(self.rings)
                self.rings.append(ring)
                lats = [p[0] for p in ring]
                lons = [p[1] for p in ring]
                for i in range(int(min(lats) // self.CELL), int(max(lats) // self.CELL) + 1):
                    for j in range(int(min(lons) // self.CELL), int(max(lons) // self.CELL) + 1):
                        self.grid[(i, j)].append(k)
        except osmium.InvalidLocationError:
            return

    def contains(self, lat, lon):
        for k in self.grid.get((int(lat // self.CELL), int(lon // self.CELL)), ()):
            ring, inside = self.rings[k], False
            for (y1, x1), (y2, x2) in zip(ring, ring[1:]):
                if (y1 > lat) != (y2 > lat) and lon < x1 + (lat - y1) * (x2 - x1) / (y2 - y1):
                    inside = not inside
            if inside:
                return True
        return False


class Ways(osmium.SimpleHandler):
    def __init__(self, parks=None):
        super().__init__()
        self.parks = parks
        self.park_paths = 0
        self.ways = []  # (node ids, coords, class, flags, name)
        self.use = defaultdict(int)
        self.pois = []  # (lat, lon, "w" water | "t" restroom)

    def node(self, n):
        # Water and restrooms for the map (Ryan, 12/17).
        a = n.tags.get("amenity")
        kind = "w" if a in ("drinking_water", "water_point") else "t" if a == "toilets" else None
        if kind and n.tags.get("access") not in ("private", "no", "customers"):
            self.pois.append((round(n.location.lat, 6), round(n.location.lon, 6), kind))

    def way(self, w):
        cls = walkable(w.tags)
        if DEBUG_BBOX and "highway" in w.tags:
            try:
                n0 = w.nodes[len(w.nodes) // 2]
                if in_debug_box(n0.lat, n0.lon):
                    t = w.tags
                    DEBUG_SEEN[(cls or "DROPPED", t.get("highway"), t.get("access"), t.get("foot"), t.get("area"),
                                t.get("footway"), t.get("informal"))] += 1
            except osmium.InvalidLocationError:
                pass
        if not cls:
            return
        try:
            ids = [n.ref for n in w.nodes]
            pts = [(n.lat, n.lon) for n in w.nodes]
        except osmium.InvalidLocationError:
            return
        if len(ids) < 2:
            return
        # A footway that isn't a sidewalk or crossing, inside a park, unpaved or named like a trail, is a
        # trail: it joins the path class so Trails routing and the map's path colouring treat it as one.
        # A bike or horse trail off the street (Ryan, 12/17: Knob Hill's trails are cycleway and bridleway) runs as
        # a trail when it's unpaved, made for mountain bikes, or inside a park.
        if cls == "cycleway" and (w.tags.get("surface") in UNPAVED or "mtb:scale" in w.tags or
                                  (w.tags.get("surface") in (None, "unpaved") and self.parks is not None and
                                   self.parks.contains(*pts[len(pts) // 2]))):
            cls = "path"
            self.park_paths += 1
        if cls == "footway" and w.tags.get("highway") == "footway" and \
                w.tags.get("footway") not in ("sidewalk", "crossing", "access_aisle"):
            mid = pts[len(pts) // 2]
            name_l = (w.tags.get("name") or "").lower()
            if w.tags.get("surface") in UNPAVED or any(k in name_l for k in TRAIL_NAME) or \
                    (self.parks is not None and self.parks.contains(mid[0], mid[1])):
                cls = "path"
                self.park_paths += 1
        flags = 0
        if w.tags.get("sidewalk", "no") not in ("no", "none", "separate") or \
                w.tags.get("sidewalk:both") == "yes" or w.tags.get("sidewalk:left") == "yes" or \
                w.tags.get("sidewalk:right") == "yes":
            flags |= FLAG_SIDEWALK
        if w.tags.get("surface") in UNPAVED or (cls == "track" and "surface" not in w.tags):
            flags |= FLAG_UNPAVED
        # Probably lit (Ryan, 12/17: lit streets for dark runs). Streets and sidewalks in town have lights
        # unless mapped lit=no; trails and park paths are dark unless mapped lit=yes.
        lit = w.tags.get("lit")
        off_street = cls in ("path", "track", "bridleway", "cycleway") or \
            (cls == "footway" and w.tags.get("footway") not in ("sidewalk", "crossing"))
        if lit == "yes" or (not off_street and lit not in ("no", "disused")):
            flags |= FLAG_LIT
        if cls == "service" and w.tags.get("service") == "parking_aisle":
            flags |= FLAG_LOT
        if w.tags.get("access") in NO and w.tags.get("foot") not in ("yes", "designated", "permissive"):
            flags |= FLAG_PRIVATE
        if w.tags.get("bridge", "no") not in ("no", "0", "false"):
            flags |= FLAG_BRIDGE
        name = w.tags.get("name") or ""
        if name in DEBUG_NAMES:
            print("way", w.id, cls, dict(w.tags))
        self.ways.append((ids, pts, CLASS_ID[cls], flags, w.tags.get("name")))
        for i, n in enumerate(ids):
            self.use[n] += 2 if i in (0, len(ids) - 1) else 1


def dist(a, b):
    lat = math.radians((a[0] + b[0]) / 2)
    return math.hypot((b[1] - a[1]) * 111320 * math.cos(lat), (b[0] - a[0]) * 110540)


def main(src, dst, min_component=200):
    parks = Parks()
    parks.apply_file(src, locations=True)
    h = Ways(parks)
    h.apply_file(src, locations=True)
    print(f"parks {len(parks.rings)}, footways counted as trails {h.park_paths}")
    for k, v in sorted(DEBUG_SEEN.items(), key=lambda kv: -kv[1]):
        print("debug box:", v, k)
    node_index, node_pts = {}, []
    edges = []  # from, to, length, class, flags, name, geometry
    names, name_index = [], {}

    def node(osm_id, pt):
        i = node_index.get(osm_id)
        if i is None:
            i = node_index[osm_id] = len(node_pts)
            node_pts.append(pt)
        return i

    for ids, pts, cls, flags, name in h.ways:
        nid = -1
        if name:
            nid = name_index.get(name)
            if nid is None:
                nid = name_index[name] = len(names)
                names.append(name)
        start = 0
        for k in range(1, len(ids)):
            if h.use[ids[k]] > 1 or k == len(ids) - 1:
                seg = pts[start:k + 1]
                length = sum(dist(a, b) for a, b in zip(seg, seg[1:]))
                a, b = node(ids[start], pts[start]), node(ids[k], pts[k])
                if a != b:
                    edges.append([a, b, max(length, 0.5), cls, flags, nid, seg[1:-1]])
                start = k

    # Drop small islands (a parking lot path, a mapping gap) so start points snap onto the real network.
    adj = defaultdict(list)
    for e in edges:
        adj[e[0]].append(e[1])
        adj[e[1]].append(e[0])
    comp = {}
    for s in adj:
        if s in comp:
            continue
        stack, members = [s], []
        comp[s] = s
        while stack:
            u = stack.pop()
            members.append(u)
            for v in adj[u]:
                if v not in comp:
                    comp[v] = s
                    stack.append(v)
        if len(members) < min_component:
            if DEBUG_BBOX and any(in_debug_box(*node_pts[u]) for u in members):
                print(f"debug box: dropped an island of {len(members)} nodes")
            for u in members:
                comp[u] = None
    edges = [e for e in edges if comp.get(e[0]) is not None]
    keep = sorted({e[0] for e in edges} | {e[1] for e in edges})
    remap = {old: new for new, old in enumerate(keep)}
    node_pts = [node_pts[i] for i in keep]
    for e in edges:
        e[0], e[1] = remap[e[0]], remap[e[1]]

    # Dead ends: peel away everything that isn't on a cycle (lots left out), so the planner never aims for a
    # cul-de-sac, a spur trail or a lot. What's left is the 2-core of the through network.
    inc = defaultdict(list)
    for i, e in enumerate(edges):
        if not e[4] & FLAG_LOT:
            inc[e[0]].append(i)
            inc[e[1]].append(i)
    deg = {n: len(v) for n, v in inc.items()}
    stack = [n for n, d in deg.items() if d <= 1]
    dead = set()
    while stack:
        u = stack.pop()
        if u in dead:
            continue
        dead.add(u)
        for i in inc[u]:
            v = edges[i][1] if edges[i][0] == u else edges[i][0]
            if v not in dead:
                deg[v] -= 1
                if deg[v] <= 1:
                    stack.append(v)
    n_dead = 0
    for e in edges:
        if e[0] in dead or e[1] in dead or e[0] not in deg or e[1] not in deg:
            e[4] |= FLAG_DEADEND
            n_dead += 1
    print(f"dead-end edges {n_dead} of {len(edges)}, lot edges {sum(1 for e in edges if e[4] & FLAG_LOT)}, "
          f"private edges {sum(1 for e in edges if e[4] & FLAG_PRIVATE)}")
    counts = defaultdict(int)
    for e in edges:
        counts[CLASSES[e[3]]] += 1
    print("edges by class:", dict(sorted(counts.items(), key=lambda kv: -kv[1])))

    geom = []
    starts = []
    for e in edges:
        starts.append(len(geom))
        geom.extend(e[6])
    starts.append(len(geom))

    def micro(v):
        return int(round(v * 1e6))

    with open(dst, "wb") as f:
        f.write(b"RCG1")
        f.write(struct.pack("<5i", 1, len(node_pts), len(edges), len(geom), len(names)))
        f.write(struct.pack(f"<{len(node_pts)}i", *[micro(p[0]) for p in node_pts]))
        f.write(struct.pack(f"<{len(node_pts)}i", *[micro(p[1]) for p in node_pts]))
        f.write(struct.pack(f"<{len(edges)}i", *[e[0] for e in edges]))
        f.write(struct.pack(f"<{len(edges)}i", *[e[1] for e in edges]))
        f.write(struct.pack(f"<{len(edges)}f", *[e[2] for e in edges]))
        f.write(struct.pack(f"<{len(edges)}b", *[e[3] for e in edges]))
        f.write(struct.pack(f"<{len(edges)}b", *[e[4] for e in edges]))
        f.write(struct.pack(f"<{len(edges)}i", *[e[5] for e in edges]))
        f.write(struct.pack(f"<{len(starts)}i", *starts))
        f.write(struct.pack(f"<{len(geom)}i", *[micro(p[0]) for p in geom]))
        f.write(struct.pack(f"<{len(geom)}i", *[micro(p[1]) for p in geom]))
        for n in names:
            b = n.encode("utf-8")[:65535]
            f.write(struct.pack("<H", len(b)))
            f.write(b)
    by_class = defaultdict(float)
    for e in edges:
        by_class[CLASSES[e[3]]] += e[2]
    print(f"nodes {len(node_pts)}, edges {len(edges)}, geometry points {len(geom)}, names {len(names)}")
    print("km by class:", {k: round(v / 1000) for k, v in sorted(by_class.items(), key=lambda kv: -kv[1])})
    lit_km = sum(e[2] for e in edges if e[4] & FLAG_LIT) / 1000
    print(f"probably lit: {round(lit_km)} km of {round(sum(e[2] for e in edges) / 1000)} km")
    # Water and restrooms beside the graph: one "lat,lon,kind" line each.
    poi_path = os.path.splitext(dst)[0] + ".poi"
    with open(poi_path, "w") as f:
        for lat, lon, kind in h.pois:
            f.write(f"{lat},{lon},{kind}\n")
    print(f"water {sum(1 for p in h.pois if p[2] == 'w')}, restrooms {sum(1 for p in h.pois if p[2] == 't')} -> {poi_path}")


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
