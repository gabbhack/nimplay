# A Hugo article with executable Nim fences

This example uses Hugo 0.172.4 with Chroma classes. The home layout includes one generated tag. The first example is a normal Markdown fence. The greeting shortcode reads a local Nim file and adds a public exercise. The page shows the original code and exercise instructions even when scripting is disabled.

Run these commands from the repository root with Hugo on PATH, Chromium installed and a [local SDK build](../../SDK.md#build-and-test) containing Nim 2.4.4. The preview mirrors the exact local script, including its SRI value. The compiler stays on the loopback host. Preparing the greeting is optional and should only be used with reviewed code.

```sh
node examples/blog/build.mjs --local
# Optionally prepare the greeting, then check both examples in Chromium.
node examples/blog/build.mjs --local --prepare
node --test tests/blog.cjs
python3 -m http.server 8080 --bind 127.0.0.1 --directory build/blog-local
```

Open [the article](http://127.0.0.1:8080/guide/). With the prepared build, Run on the greeting loads the index and one WASM file. Change the name and run again. Check compares against the fixed sample. Editing the greeting or running the Markdown example uses the compiler after an explicit action.

For a real site, first verify a signed release and its tag. Set `baseURL` in `hugo.toml` to your Pages URL, retaining the `/guide/` path or adjusting the path in `build.mjs` as well. Run `node examples/blog/build.mjs --prepare` to build `build/blog/guide/` with the release destinations. Never publish the local preview. Keep all previously referenced files under `guide/programs/` and their licenses when updating. The build reuses matching immutable files and stops on a conflict.
