## Only parse one in-memory source. Avoid nifler's CLI, dependency scanner and
## native tools. The module suffix is Nimony's hash for the file main.nim.
import bridge
parseFile("main.nim", "mai3r4ykk.p.nif", true, false, false)
