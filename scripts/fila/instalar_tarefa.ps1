<#
.SYNOPSIS
  Instala a coleta diária de line-ups (São Francisco do Sul e Paranaguá) no
  Agendador de Tarefas do Windows.

.DESCRIPTION
  Copia coletar_lineups.py e ler_lineups.py para uma pasta fixa (fora do
  repositório e fora da pasta de dados), escreve o rodar_coleta.cmd e registra
  a tarefa "\NOKAHI\Coleta line-ups PHAROS", todo dia às 18h.

  A tarefa roda como a própria usuária, sem privilégio extra e sem guardar
  senha, quando a sessão do Windows está aberta. Se às 18h o computador estiver
  desligado ou sem sessão, ela roda assim que a sessão abrir.

  A coleta roda com "python -I" (o conteúdo baixado é dado não confiável). O
  leitor roda sem -I porque precisa do PyMuPDF do site-packages do usuário, e
  sempre a partir da pasta dos scripts, nunca da pasta de dados.

  Rodar de novo atualiza os scripts e a tarefa.

.EXAMPLE
  powershell -File scripts\fila\instalar_tarefa.ps1
#>
param(
    [string]$Instalacao = (Join-Path $HOME 'Documents\Nokahi\Automacoes\coleta_lineups'),
    [string]$Dados = (Join-Path $HOME 'Documents\Nokahi\Dados\lineups'),
    [string]$Hora = '18:00',
    [string]$Python = ''
)
$ErrorActionPreference = 'Stop'
$origem = $PSScriptRoot

if (-not $Python) {
    $Python = (& python -c "import sys; print(sys.executable)").Trim()
}
& $Python -c "import fitz" 2>$null
if ($LASTEXITCODE -ne 0) {
    throw "O Python '$Python' não tem o PyMuPDF. Rode: `"$Python`" -m pip install --user pymupdf"
}

New-Item -ItemType Directory -Force -Path $Instalacao | Out-Null
New-Item -ItemType Directory -Force -Path $Dados | Out-Null
Copy-Item -Force (Join-Path $origem 'coletar_lineups.py') $Instalacao
Copy-Item -Force (Join-Path $origem 'ler_lineups.py') $Instalacao

$log = Join-Path $Dados 'execucao.log'
$cmd = @"
@echo off
rem Gerado por instalar_tarefa.ps1. Nao editar: rode o instalador de novo.
setlocal
set PYTHONIOENCODING=utf-8
cd /d "%~dp0"
echo ===== %date% %time% >> "$log"
"$Python" -I "%~dp0coletar_lineups.py" --destino "$Dados" >> "$log" 2>&1
"$Python" "%~dp0ler_lineups.py" --pendentes --destino "$Dados" >> "$log" 2>&1
"@
Set-Content -Path (Join-Path $Instalacao 'rodar_coleta.cmd') -Value $cmd -Encoding ASCII

$acao = New-ScheduledTaskAction -Execute 'cmd.exe' `
    -Argument "/c `"`"$(Join-Path $Instalacao 'rodar_coleta.cmd')`"`"" `
    -WorkingDirectory $Instalacao
$gatilho = New-ScheduledTaskTrigger -Daily -At $Hora
$config = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries -RunOnlyIfNetworkAvailable `
    -ExecutionTimeLimit (New-TimeSpan -Minutes 30)
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" `
    -LogonType Interactive -RunLevel Limited
Register-ScheduledTask -TaskPath '\NOKAHI\' -TaskName 'Coleta line-ups PHAROS' `
    -Action $acao -Trigger $gatilho -Settings $config -Principal $principal `
    -Description 'Baixa os line-ups de São Francisco do Sul e Paranaguá e gera os CSVs (PHAROS, Fila & Atracação).' `
    -Force | Out-Null

Write-Output "Tarefa \NOKAHI\Coleta line-ups PHAROS registrada: todo dia às $Hora."
Write-Output "Scripts: $Instalacao"
Write-Output "Dados:   $Dados"
Write-Output "Python:  $Python"
