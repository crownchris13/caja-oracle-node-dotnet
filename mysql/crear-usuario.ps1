# Crea en MySQL las bases caja_net (API C#) y legado (origen de la
# migración) y el usuario de la app. Lee el usuario y la clave del .env
# de la raíz del proyecto. MySQL te pedirá la clave de root.
$ErrorActionPreference = 'Stop'
$raiz = Split-Path $PSScriptRoot -Parent
$envVars = @{}
Get-Content (Join-Path $raiz '.env') | Where-Object { $_ -match '^\s*[A-Z_]+=' } | ForEach-Object {
    $nombre, $valor = $_ -split '=', 2
    $envVars[$nombre.Trim()] = $valor.Trim()
}

$sql = @"
CREATE DATABASE IF NOT EXISTS caja_net CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;
CREATE DATABASE IF NOT EXISTS legado   CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;
CREATE USER IF NOT EXISTS '$($envVars.MYSQL_USER)'@'localhost' IDENTIFIED BY '$($envVars.MYSQL_PASSWORD)';
GRANT ALL PRIVILEGES ON caja_net.* TO '$($envVars.MYSQL_USER)'@'localhost';
GRANT ALL PRIVILEGES ON legado.*   TO '$($envVars.MYSQL_USER)'@'localhost';
FLUSH PRIVILEGES;
SELECT 'Usuario y bases listos' AS resultado;
"@

$mysql = 'C:\Program Files\MySQL\MySQL Server 8.0\bin\mysql.exe'
Write-Host 'Escribe la clave de root de MySQL cuando la pida:'
$sql | & $mysql -u root -p
