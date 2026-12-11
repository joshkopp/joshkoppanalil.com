Source for /motion/game.js (JK Grand Prix). Bundled with three@0.187.0:

    npm i three@0.187.0 esbuild
    npx esbuild src/main.js --bundle --minify --format=esm --target=es2020 --outfile=game.js

Circuits (src/circuits.js) are traced from the MIT-licensed GeoJSON outlines at github.com/bacinger/f1-circuits,
converted to metres with the start/finish line first and points in race direction.
Car handling lives in src/physics.js; lap records are stored by the gp_submit_lap / gp_board / gp_records RPCs.
