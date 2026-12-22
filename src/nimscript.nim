## One invocation per worker. The JS host owns the lifetime of the WASM heap.
import std/os
import "$nim"/compiler/[nimeval, llstream, options, lineinfos, msgs]

const
  lib = "/nim/lib"
  source = "/tmp/main.nim"

when not declared(stdlibDirs): # private until Nim 1.6.8
  const stdlibDirs = ["pure", "core", "arch", "pure/collections", "pure/concurrency",
    "pure/unidecode", "impure", "wrappers", "wrappers/linenoise", "windows", "posix", "js"]

type ScriptError = object of CatchableError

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
  if level == Severity.Hint or conf.m.errorOutputs == {}: return
  let file = conf.toFullPath(loc.fileIndex)
  reportDiagnostic(file.cstring, loc.line.cint, loc.col.cint + 1,
                   cstring($level), message.cstring)
  if level == Severity.Error:
    raise newException(ScriptError, message)
  # msgs.liMessage prints the formatted warning immediately after this hook.
  # Consume that write only: echo and VM stack traces also use msgWriteln.
  if level == Severity.Warning and conf.writelnHook.isNil:
    conf.writelnHook = proc (text: string) {.gcsafe.} =
      conf.writelnHook = nil

proc runScript(script: cstring): cint {.exportc.} =
  try:
    let code = $script
    writeFile(source, code)
    var paths = @[lib]
    for subdir in stdlibDirs:
      paths.add(lib / subdir)
    let interpreter = createInterpreter(source, paths,
      defines = @[("nimscript", "true"), ("nimconfig", "true")])
    defer: interpreter.destroyInterpreter()
    interpreter.registerErrorHook(onMessage)
    interpreter.evalScript(llStreamOpen(code))
  except ScriptError:
    return 1
  except CatchableError as err:
    reportDiagnostic(source, 0, 0, "Error", err.msg.cstring)
    return 1

# Nim uses this path on Linux when resolving the compiler location.
createSymlink("/nim/bin/nim", "/proc/self/exe")
