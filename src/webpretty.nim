## Run nimpretty on a single module in MEMFS, without its CLI or temp files.
{.define: nimpretty.}
import "$nim"/nimpretty/nimpretty

prettyPrint("/tmp/input.nim", "/tmp/output.nim", PrettyOptions(indWidth: 2, maxLineLen: 80))
