import { toolchainPrograms } from '@omnioperator/cp-core';

// A closed script, generated only from the CP catalog. Do not interpolate
// project data, user arguments or host paths. Only compact numeric versions
// and status codes cross the output boundary. Discovery alone is not success.
export function toolchainScript(windows: boolean) {
  // A negative Get-Command lookup in Windows PowerShell can trigger a
  // cold scan of unrelated modules. Check only this job's private PATH
  // and the tsc wrapper supplied by the guest. Do not read stdin.
  if (windows)
    return String.raw`
$PSModuleAutoLoadingPreference='None'
foreach ($tool in '${toolchainPrograms.powershell.join("','")}') {
  $state='failed'
  $global:LASTEXITCODE=0
  try {
    if ($tool -eq 'PowerShell') { $value=$PSVersionTable.PSVersion.ToString() }
    else {
      $found=$tool -eq 'tsc' -and $env:OMNI_TSC
      if (!$found) {
        foreach ($dir in $env:PATH.Split(';')) {
          foreach ($suffix in '','.exe','.cmd','.bat','.com') {
            if ([IO.File]::Exists([IO.Path]::Combine($dir, $tool+$suffix))) { $found=$true; break }
          }
          if ($found) { break }
        }
      }
      if (!$found) {
        [Console]::Out.WriteLine("$tool missing")
        continue
      }
      if ($tool -eq 'cmd.exe') { $value = & cmd.exe /d /c ver }
      elseif ($tool -in 'where.exe','findstr.exe') { $null = & $tool /? 2>&1; $value='ok' }
      else { $value = & $tool --version 2>&1 }
    }
    if ($LASTEXITCODE -eq 0) {
      if (($value -join ' ') -match '([0-9]{1,6}(?:\.[0-9]{1,8}){1,3})') { $state=$Matches[1] }
      elseif ($tool -in 'where.exe','findstr.exe') { $state='ok' }
      else { $state='unknown' }
    }
  } catch { $state='failed' }
  [Console]::Out.WriteLine("$tool $state")
}
exit 0`;
  return String.raw`
for tool in ${toolchainPrograms.bash.join(' ')}; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    printf '%s missing\n' "$tool"
    continue
  fi
  case "$tool" in
    go) set -- go version ;;
    sh) set -- sh -c 'printf ok' ;;
    java) set -- java -version ;;
    *) set -- "$tool" --version ;;
  esac
  if declare -F "$tool" >/dev/null; then
    value=$("$@" 2>&1)
  else
    value=$(timeout -k 1 5 "$@" 2>&1)
  fi
  code=$?
  if [[ $code == 124 || $code == 137 ]]; then state=timeout
  elif [[ $code != 0 ]]; then state=failed
  elif [[ $tool == sh && $value == ok ]]; then state=ok
  elif [[ $value =~ ([0-9]{1,6}([.][0-9]{1,8}){1,3}) ]]; then state=$BASH_REMATCH
  else state=unknown
  fi
  printf '%s %s\n' "$tool" "$state"
done
exit 0`;
}
