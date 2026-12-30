const path = require('node:path');
const ts = require('typescript');

test('defineConfig supplies the native addon helper while 3.0 callers can omit it', () => {
  const file = path.join(__dirname, 'fixtures', 'config-factory.ts');
  const program = ts.createProgram([file], {
    strict: true,
    noPropertyAccessFromIndexSignature: true,
    noEmit: true,
    module: ts.ModuleKind.NodeNext,
    types: [],
  });
  // The unit job checks consumers before installing the Rspack peer dependencies.
  const source = program.getSourceFile(file);
  expect(source).toBeDefined();
  const diagnostics = ts.getPreEmitDiagnostics(program, source);
  expect(diagnostics.map(d => ts.flattenDiagnosticMessageText(d.messageText, '\n'))).toEqual([]);
});
