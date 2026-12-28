#!/bin/zsh
# Publish the web game: ct.gokart.games (the code), ctlow.gokart.games (asset-release/lowres)
# and cthigh.gokart.games (asset-release/hires) as three Cloudflare static-asset Workers.
# The asset hosts send CORS headers (_headers); their Brotli .br copies are left out, as Cloudflare
# compresses on its own, but for lowres' largest .glb and .BIN, which it does not: ctlow.js sends those.
set -e
cd "${0:A:h}/.."
for dir in asset-release/lowres asset-release/hires; do
  printf '/*\n  Access-Control-Allow-Origin: *\n  Cache-Control: public, max-age=86400\n' > $dir/_headers
  printf '*.br\n.git\n.gitignore\n.DS_Store\nREADME.md\n' > $dir/.assetsignore
done
printf '!/models/BINC*.glb.br\n!/models/BINC*.BIN.br\n!/disc/*.BIN.br\n!/characters/motions.glb.br\n' >> asset-release/lowres/.assetsignore
node tools/bake_city.mjs   # the cities ready to be drawn, by the same code as the build's
VITE_ASSETS=https://ctlow.gokart.games/ VITE_PACK=https://cthigh.gokart.games/ npm run build
for site in ctlow cthigh ct; do npx wrangler@4 deploy -c deploy/$site.toml; done
