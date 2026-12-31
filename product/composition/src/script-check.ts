import type { Command } from '@omnioperator/cp-contracts';
import type { AgentExecutionKind } from './agent-capabilities.js';

// These launchers run inside a disposable CP12 Node check. Keep source paths
// separate from both languages. Syntax validation never evaluates a script.
export const shellSource = /\.(?:sh|bash|zsh|ps1|psm1)$/i;
export const shellTest = /(?:^|[/.])(?:test|spec|check)\.(?:sh|bash|zsh|ps1|psm1)$/i;
// The original file order is pinned across independent verification.
// Never derive this set from a recheck, where every file is read-only.
export function scriptInputIndices(files: readonly string[], writable: readonly string[]) {
  const selected = new Set(writable);
  return files.flatMap((name, i) => (shellSource.test(name) && !selected.has(name) ? [i] : []));
}
export function scriptEngine(file: string) {
  if (/\.(?:sh|bash|zsh)$/i.test(file)) return 'linux-bash';
  if (/\.(?:ps1|psm1)$/i.test(file)) return 'windows-powershell';
  return;
}

const bashSyntax = String.raw`if(process.platform!=='linux') process.exit(1);
const fs=require('node:fs'), cp=require('node:child_process');
for(const path of process.argv.slice(1)){
  const source=fs.readFileSync(path,'utf8');
  if(!source.trim()||source.includes('\0'))process.exit(1);
  const sh=/^#![ \t]*\/(?:usr\/)?bin\/(?:env[ \t]+)?(?:da)?sh(?:[ \t\r\n]|$)/.test(source);
  const args=sh?['-n',path]:['--noprofile','--norc','-n','--',path];
  const r=cp.spawnSync(sh?'/usr/bin/dash':'/usr/bin/bash',args,{stdio:'inherit',timeout:30000});
  if(r.status!==0)process.exit(1);
}`;

// Zsh has different grammar. Do not accept a Bash result when an older
// guest lacks Zsh, or use a project-supplied interpreter.
export const zshSource = /\.zsh$/i;
const zshSyntax = String.raw`if(process.platform!=='linux') process.exit(1);
const fs=require('node:fs'), cp=require('node:child_process');
for(const path of process.argv.slice(1)){
  const source=fs.readFileSync(path,'utf8');
  if(!source.trim()||source.includes('\0'))process.exit(1);
  const r=cp.spawnSync('/usr/bin/zsh',['-f','-n','--',path],{stdio:'inherit',timeout:30000});
  if(r.error?.code==='ENOENT')console.error('Zsh is unavailable in the selected image.');
  if(r.status!==0)process.exit(1);
}`;

const parsePowerShell = String.raw`$ErrorActionPreference='Stop'
try {
  foreach($file in $env:OMNI_CHECK_FILES.Split([char]10)) {
    $text=[IO.File]::ReadAllText([IO.Path]::Combine([Environment]::CurrentDirectory,$file))
    if([string]::IsNullOrWhiteSpace($text) -or $text.IndexOf([char]0) -ge 0) { exit 1 }
    $tokens=$null
    $issues=$null
    $null=[System.Management.Automation.Language.Parser]::ParseInput($text,[ref]$tokens,[ref]$issues)
    if($issues.Length) {
      foreach($issue in $issues){
        [Console]::Error.WriteLine($file+':'+$issue.Extent.StartLineNumber+':'+$issue.Extent.StartColumnNumber+' '+$issue.ErrorId)
      }
      exit 1
    }
  }
} catch { [Console]::Error.WriteLine('PowerShell parser unavailable'); exit 1 }
exit 0`;
const psSyntax = `if(process.platform!=='win32') process.exit(1);
const cp=require('node:child_process'), path=require('node:path');
const exe=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
const r=cp.spawnSync(exe,['-NoLogo','-NoProfile','-NonInteractive','-Command',${JSON.stringify(parsePowerShell)}],
{env:{...process.env,OMNI_CHECK_FILES:process.argv.slice(1).join('\\n')},stdio:'inherit',windowsHide:true,timeout:30000});
if(r.status!==0)process.exit(1);`;

export function scriptCheck(files: readonly string[]) {
  const engine = scriptEngine(files[0] ?? '');
  if (!engine || !files.every((file) => scriptEngine(file) === engine)) return;
  if (files.some((file) => zshSource.test(file)))
    return files.every((file) => zshSource.test(file)) ? ['-e', zshSyntax] : undefined;
  return ['-e', engine === 'linux-bash' ? bashSyntax : psSyntax];
}

export function supportsScriptCheck(execution: AgentExecutionKind, command: Command) {
  if (command.program !== 'node' || command.args[0] !== '-e') return true;
  const script = command.args[1];
  if (script === bashSyntax || script === zshSyntax) return execution === 'linux-bash';
  if (script === psSyntax) return execution === 'windows-powershell';
  return true;
}
