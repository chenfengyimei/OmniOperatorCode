// Only preloaded by the CLI test child. Record ownership transitions on its pipes.
Object.defineProperty(process.stdout, 'isTTY', { value: true });
Object.defineProperty(process.stdin, 'isTTY', { value: true });
process.stdin.isRaw = false;
process.stdin.setRawMode = (raw) => {
  process.stdin.isRaw = raw;
  process.stderr.write(raw ? 'raw-on\n' : 'raw-off\n');
  return process.stdin;
};
