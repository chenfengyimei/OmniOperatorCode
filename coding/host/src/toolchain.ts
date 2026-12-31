import { toolchainHeader, toolchainPrograms } from '@omnioperator/cp-core';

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
$probe = [Guid]::NewGuid().ToString('N')
$zip = $probe+'.zip'
$unpacked = $probe+'-unpacked'
$testFile = [IO.Path]::Combine([Environment]::CurrentDirectory,$probe)
[Console]::Out.WriteLine('${toolchainHeader}')
foreach ($tool in '${toolchainPrograms.powershell.join("','")}') {
  $state='failed'
  $global:LASTEXITCODE=0
  try {
    if ($tool -eq 'PowerShell') { $value=$PSVersionTable.PSVersion.ToString() }
    elseif ($tool -eq 'Get-Command') {
      $loaded=Get-Command -Name Get-ChildItem -CommandType Cmdlet -ListImported -ErrorAction Stop
      if ($loaded.Name -ne 'Get-ChildItem') { throw 'unavailable' }
      $value='ok'
    }
    elseif ($tool -eq 'omni-pack') {
      [IO.File]::WriteAllText($testFile,'ok')
      omni-pack $probe $zip
      $archive = [IO.Compression.ZipFile]::OpenRead($testFile+'.zip')
      try { if ($archive.GetEntry($probe).Length -eq 2) { $state='ok' } }
      finally { $archive.Dispose() }
      [Console]::Out.WriteLine("$tool $state")
      continue
    }
    elseif ($tool -eq 'omni-unzip') {
      omni-unzip $zip $unpacked
      if ([IO.File]::ReadAllText([IO.Path]::Combine($testFile+'-unpacked',$probe)) -ceq 'ok') { $state='ok' }
      [Console]::Out.WriteLine("$tool $state")
      continue
    }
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
      if ($tool -eq 'omni-ps') {
        $reply = & omni-ps.cmd 'Write-Output 42' 2>&1
        if ($LASTEXITCODE -eq 0 -and ($reply -join ' ') -ceq '42') { $state='ok' }
        [Console]::Out.WriteLine("$tool $state")
        continue
      }
      if ($tool -eq 'tar.exe') {
        [IO.File]::WriteAllText($testFile,'ok')
        $direct = $false
        try {
          & tar.exe -cf ($probe+'.tar') $probe 2>$null
          if ($LASTEXITCODE -eq 0) {
            $read = & tar.exe -xOf ($probe+'.tar') $probe 2>$null
            $direct = $LASTEXITCODE -eq 0 -and $read -ceq 'ok'
          }
        } catch { $direct = $false }
        if (!$direct) {
          omni-pack $probe ($probe+'-converted.tar')
          $read = & tar.exe -xOf ($probe+'-converted.tar') $probe 2>$null
          if ($LASTEXITCODE -eq 0 -and $read -ceq 'ok') { $state='via-pack' }
          [Console]::Out.WriteLine("$tool $state")
          continue
        }
        $value = & tar.exe --version 2>&1
      }
      elseif ($tool -eq 'cmd.exe') { $value = & cmd.exe /d /c ver }
      elseif ($tool -in 'where.exe','findstr.exe') { $null = & $tool /? 2>&1; $value='ok' }
      else { $value = & $tool --version 2>&1 }
    }
    if ($LASTEXITCODE -eq 0) {
      if (($value -join ' ') -match '([0-9]{1,6}(?:\.[0-9]{1,8}){1,3})') { $state=$Matches[1] }
      elseif ($tool -in 'where.exe','findstr.exe','Get-Command') { $state='ok' }
      else { $state='unknown' }
    }
  } catch { $state='failed' }
  [Console]::Out.WriteLine("$tool $state")
}
exit 0`;
  return String.raw`
printf '%s\n' '${toolchainHeader}'
for tool in ${toolchainPrograms.bash.join(' ')}; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    printf '%s missing\n' "$tool"
    continue
  fi
  case "$tool" in
    go) set -- go version ;;
    sh) set -- sh -c 'printf ok' ;;
    java) set -- java -version ;;
    javap) set -- javap -version ;;
    awk) set -- awk -W version ;;
    zip|unzip) set -- "$tool" -v ;;
    omni-tty) set -- omni-tty bash -c 'test -t 0 && test -t 1 && test -t 2 && printf ok' ;;
    *) set -- "$tool" --version ;;
  esac
  if declare -F "$tool" >/dev/null; then
    value=$("$@" </dev/null 2>&1)
  else
    value=$(timeout -k 1 5 "$@" </dev/null 2>&1)
  fi
  code=$?
  if [[ $code == 124 || $code == 137 ]]; then state=timeout
  elif [[ $code != 0 ]]; then state=failed
  elif [[ $tool == sh || $tool == omni-tty ]]; then
    if [[ $value == ok ]]; then state=ok; else state=failed; fi
  elif [[ $tool == gradle || $tool == mvn || $tool == pytest ]]; then
    case "$tool" in
      gradle) tag='^Gradle ([0-9]{1,6}([.][0-9]{1,8}){1,3})$' ;;
      mvn) tag='^Apache Maven ([0-9]{1,6}([.][0-9]{1,8}){1,3})( |$)' ;;
      pytest) tag='^pytest ([0-9]{1,6}([.][0-9]{1,8}){1,3})$' ;;
    esac
    state=unknown
    while IFS= read -r line; do
      [[ $line =~ $tag ]] || continue
      if [[ $state != unknown ]]; then state=unknown; break; fi
      state=${'$'}{BASH_REMATCH[1]}
    done <<<"$value"
  elif [[ $value =~ ([0-9]{1,6}([.][0-9]{1,8}){1,3}) ]]; then state=$BASH_REMATCH
  else state=unknown
  fi
  printf '%s %s\n' "$tool" "$state"
done
exit 0`;
}
