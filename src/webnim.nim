## Compile a project in MEMFS. Only Run prepares C for the worker to link
## for WASI or Linux. Other formats stop at the requested compiler stage.
import std/[os, strutils]
import "$nim"/compiler/[options, lineinfos, msgs, commands, condsyms, cgen,
  extccomp, idents, modulegraphs, pathutils, platform, ast, passes, syntaxes]
when (NimMajor, NimMinor) >= (2, 4):
  import "$nim"/compiler/renderer
else:
  import "$nim"/compiler/types
when NimMajor >= 2:
  import "$nim"/compiler/pipelines
else:
  import "$nim"/compiler/[modules, sem, jsgen]

const
  lib = "/nim/lib"
  source = "/tmp/main.nim"

when not declared(stdlibDirs): # private until Nim 1.6.8
  const stdlibDirs = ["pure", "core", "arch", "pure/collections", "pure/concurrency",
    "pure/unidecode", "impure", "wrappers", "wrappers/linenoise", "windows", "posix", "js"]

{.emit: """
#include <emscripten.h>
EM_JS(void, reportDiagnostic, (const char *file, int line, int column,
                                const char *level, const char *message), {
  Module['diagnostic']({file: UTF8ToString(file), line, column,
    level: UTF8ToString(level), message: UTF8ToString(message)});
});
""".}
proc reportDiagnostic(file: cstring; line, column: cint; level, message: cstring)
  {.importc, nodecl, gcsafe.}

proc onMessage(conf: ConfigRef; loc: TLineInfo; message: string;
               level: Severity) {.gcsafe.} =
  # `compiles(...)` can emit speculative errors while loading the standard
  # library. Never turn these into real errors or abort the outer evaluation.
  if conf.m.errorOutputs == {}: return
  if level == Severity.Hint:
    const prefix = "expanded macro: "
    const suffix = " [ExpandMacro]"
    if not message.startsWith(prefix) or not message.endsWith(suffix): return
    echo message[prefix.len ..< message.len - suffix.len]
  else:
    let file = conf.toFullPath(loc.fileIndex)
    reportDiagnostic(file.cstring, loc.line.cint, loc.col.cint + 1,
                     cstring($level), message.cstring)
  # Suppress the formatted copy, but not other writes (e.g. static: echo).
  let previous = conf.writelnHook
  conf.writelnHook = proc (text: string) {.gcsafe.} = conf.writelnHook = previous

proc configureWasi(conf: ConfigRef) =
  conf.setCC("clang", unknownLineInfo)
  template option(name, value: string) =
    processSwitch(name, value, passCmd2, unknownLineInfo, conf)
  option("threads", "off")
  when NimMajor >= 2: option("mm", "arc")
  else: option("gc", "arc")
  # WASI has 64-bit time_t and no signals or setjmp. ARC uses goto exceptions, but
  # some releases still emit a jmp_buf field in the exception context.
  for name in ["useMalloc", "noSignalHandler", "nimBuiltinSetjmp", "nimUse64BitCTime"]:
    defineSymbol(conf.symbols, name)

proc configureOptions(conf: ConfigRef) =
  # The worker sends individual, normalized options, never a command line.
  # Keep the target, toolchain and output paths under the driver's control.
  for i in 2..paramCount():
    let pair = paramStr(i).split(':', 1)
    if pair.len != 2: quit("Invalid compiler option")
    case pair[0]
    of "define", "opt", "checks", "boundchecks", "expandmacro", "expandarc":
      # passCmd1 applies Nim's built-in release/danger settings. The worker
      # sends the resolved optimization and check switches after the defines.
      processSwitch(pair[0], pair[1], passCmd1, unknownLineInfo, conf)
    else: quit("Unsupported compiler option")
  # Nim's default nim.cfg also defines release for danger. We don't load it
  # here, and replaying the release switch would undo explicit --opt overrides.
  if conf.isDefined("danger"): defineSymbol(conf.symbols, "release")

proc printTree(n: PNode; depth = 0) =
  let indent = repeat("  ", depth)
  if n == nil:
    echo indent, "Nil"
    return
  var line = indent & ($n.kind)[2..^1]
  case n.kind
  of nkIdent: line.add " " & n.ident.s.escape
  of nkSym: line.add " " & n.sym.name.s.escape
  of nkCharLit..nkInt64Lit: line.add " " & $n.intVal
  of nkUIntLit..nkUInt64Lit: line.add " " & $cast[uint64](n.intVal)
  of nkFloatLit..nkFloat128Lit: line.add " " & $n.floatVal
  of nkStrLit..nkTripleStrLit: line.add " " & n.strVal.escape
  else: discard
  if n.typ != nil: line.add " : " & typeToString(n.typ)
  echo line
  for i in 0..<n.safeLen: printTree(n[i], depth + 1)

proc openTree(graph: ModuleGraph; module: PSym; idgen: IdGenerator): PPassContext =
  if sfMainModule in module.flags: new(result)

proc showTree(ctx: PPassContext; n: PNode): PNode =
  if ctx != nil: printTree(n)
  result = n

proc explore(graph: ModuleGraph; format: string) =
  let conf = graph.config
  # --expandArc writes directly to stdout. Keep VM echo on the compiler log.
  if not stdout.reopen("/out/report.tmp", fmWrite): quit("Cannot open report")
  conf.writelnHook = proc (text: string) {.gcsafe.} =
    if conf.m.errorOutputs != {}: stderr.writeLine(text)
  if format == "ast":
    printTree(parseFile(conf.fileInfoIdx(AbsoluteFile(source)), graph.cache, conf))
  elif format == "typed":
    when NimMajor >= 2: graph.registerPass(passes.semPass)
    graph.registerPass(makePass(openTree, showTree))
    graph.compileProject()
    if stdout.getFilePos() == 0: echo "StmtList"
  else:
    if format == "macro":
      conf.options.incl optHints
      for kind in hintMin..hintMax:
        conf.setNoteDefaults(kind, kind == hintExpandMacro)
    if format == "check":
      conf.setCmd(cmdCheck)
      defineSymbol(conf.symbols, "nimcheck")
    when NimMajor >= 2:
      graph.setPipelinePass(if format == "arc": CgenPass else: SemPass)
      graph.compilePipelineProject()
    else:
      if format == "arc": graph.registerPass(cgenPass)
      graph.compileProject()
    if format == "check": echo "Check passed."
  if conf.errorCounter > 0: quit(1)
  # A compile-time quit(0) must not publish a partial report.
  close(stdout)
  moveFile("/out/report.tmp", "/out/report")

proc generate(format: string) =
  let inspect = format in ["check", "ast", "typed", "macro", "arc"]
  let wasi = format == "run" or inspect
  let linuxArm = format in ["linuxarm", "linuxthreads"]
  let conf = newConfigRef()
  conf.structuredErrorHook = onMessage
  initDefines(conf.symbols)
  conf.setCommandEarly(if wasi or linuxArm: "c" else: format)
  if linuxArm:
    setTarget(conf.target, osLinux, cpuArm64)
    conf.setCC("tcc", unknownLineInfo)
    let threaded = format == "linuxthreads"
    processSwitch("threads", if threaded: "on" else: "off", passCmd2, unknownLineInfo, conf)
    # TinyCC on aarch64 has no native TLS for Nim threadvars.
    if threaded: conf.globalOptions.incl optTlsEmulation
    when NimMajor >= 2: processSwitch("mm", "arc", passCmd2, unknownLineInfo, conf)
    else: processSwitch("gc", "arc", passCmd2, unknownLineInfo, conf)
  conf.setFromProjectName(source)
  conf.libpath = AbsoluteDir(lib)
  conf.searchPaths.add(conf.libpath)
  for subdir in stdlibDirs:
    conf.searchPaths.add(AbsoluteDir(lib / subdir))
  # Nested ordinary imports prefer the project root over installed packages.
  # Put this fallback under libpath so pkg/ skips it; normal imports resolve
  # the symlink back to /tmp for diagnostics.
  const fallback = lib / ".project"
  createSymlink(conf.projectPath.string, fallback)
  conf.searchPaths.add(AbsoluteDir(fallback))
  if dirExists("/packages"):
    for kind, path in walkDir("/packages"):
      if kind == pcDir: conf.searchPaths.add(AbsoluteDir(path))
  conf.nimcacheDir = AbsoluteDir("/out")
  conf.outDir = conf.projectPath
  # std/compilesettings reads the output name during semantic analysis.
  let ext = if conf.backend == backendJs: ".js" else: platform.OS[conf.target.targetOS].exeExt
  conf.outFile = RelativeFile(conf.projectName & ext)
  conf.globalOptions.incl optCompileOnly
  conf.options.excl optHints
  defineSymbol(conf.symbols, $conf.backend)
  if wasi: configureWasi(conf)
  configureOptions(conf)

  let graph = newModuleGraph(newIdentCache(), conf)
  when NimMajor < 2: graph.registerPass(semPass)
  if inspect:
    explore(graph, format)
    return
  if conf.backend == backendJs:
    conf.exc = excCpp
    setTarget(conf.target, osJS, cpuJS)
    defineSymbol(conf.symbols, "ecmascript")
    when NimMajor >= 2: graph.setPipelinePass(JSgenPass)
    else: graph.registerPass(JSgenPass)
  else:
    if not wasi:
      extccomp.initVars(conf)
      when declared(backendNif):
        if conf.backend == backendNif:
          graph.setPipelinePass(NifgenPass)
          graph.compilePipelineProject()
          if conf.errorCounter > 0: quit(1)
          return
      when NimMajor >= 2:
        # Only generated-code views use the compiler's default memory manager.
        # Linux Run has already selected ARC, just like WASI.
        if not linuxArm: conf.initOrcDefines()
      if conf.exc == excNone:
        conf.exc = if conf.backend == backendCpp: excCpp else: excSetjmp
    if not conf.ccHasSaneOverflow:
      defineSymbol(conf.symbols, "nimEmulateOverflowChecks")
    when NimMajor >= 2: graph.setPipelinePass(CgenPass)
    else: graph.registerPass(cgenPass)
  when NimMajor >= 2: graph.compilePipelineProject()
  else: graph.compileProject()
  if conf.errorCounter > 0: quit(1)
  if conf.backend != backendJs:
    # Keep normal program semantics while generating module cleanup. Only
    # replace the C entry point with wasi_main.c once ARC teardown is in place.
    if wasi: conf.globalOptions.incl optNoMain
    cgenWriteModules(graph.backend, conf)
    if linuxArm:
      # Let Nim resolve relative paths, macros and conditional .compile
      # pragmas. The worker matches these names to installed package blobs;
      # never forward custom compiler arguments, commands or linker flags.
      var paths: seq[string]
      for unit in conf.toCompile:
        if CfileFlag.External in unit.flags:
          paths.add normalizedPath(unit.cname.string)
      if paths.len > 0: writeFile("/out/package-c", paths.join("\n"))

generate(paramStr(1))
