# Waymark maps and web page

Map area packs for the Waymark running app (formerly Route Creator), and Waymark's web page.

- **Map areas:** offline map tiles, a walking graph, a hills grid, and water fountains and restrooms for a box of
  the map. The app's **Map areas** list downloads them from the `areas` release here.
- **Web page** (`docs/`, GitHub Pages at photoshopgeek.github.io/route-creator-maps): opens routes shared from the
  app as links, and plans routes on any phone, iPhone included. Planning runs the app's own route engine, compiled
  to JavaScript (`docs/engine/engine.js`, built from the private app repo), on the map data in `docs/data/`.
- Add an area: **Actions → Add area → Run workflow**, with a name, a box (`west,south,east,north`) and the
  Geofabrik extract it sits in. It takes 10 to 20 minutes, and the area joins the web planner too.
- The web planner's map data is rebuilt from fresh OpenStreetMap on the 3rd of each month (**Refresh web maps**).
- Data: © OpenStreetMap contributors (ODbL), map tiles from the Protomaps daily build and OpenFreeMap, elevation
  from the AWS Terrain Tiles (Mapzen terrarium), satellite imagery from USGS. MapLibre GL JS (BSD).

Nothing personal lives here.
