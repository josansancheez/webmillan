<?php
/**
 * Router ligero para el servidor PHP de desarrollo local (php -S 127.0.0.1:8000 scripts/dev-router.php)
 * Emula las URLs limpias sin .html definidas en .htaccess (ej. /portal-clientes -> /portal-clientes.html).
 */
$uriPath = parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH) ?: '/';
$root = dirname(__DIR__);
$fullPath = $root . $uriPath;

// 0. Bloquear acceso directo a directorios y archivos sensibles (emulando .htaccess en local)
if (str_contains($uriPath, '..')
    || preg_match('#^/(\.git|data|scripts)(/|$)#i', $uriPath)
    || preg_match('#^/(AGENTS\.md|\.env|package(-lock)?\.json)$#i', $uriPath)
    || preg_match('#\.(sqlite|sqlite3|db|log|bak|sql)$#i', $uriPath)) {
    http_response_code(403);
    header('Content-Type: text/plain; charset=utf-8');
    echo '403 Forbidden';
    return true;
}

// 1. Si es un archivo real (PHP, CSS, JS, imagen, HTML...), servirlo normalmente
if ($uriPath !== '/' && is_file($fullPath)) {
    return false;
}

// 2. Si es una URL limpia sin .html (ej. /portal-clientes) y existe el .html, servirlo
$trimmed = rtrim($uriPath, '/');
if ($trimmed !== '' && is_file($root . $trimmed . '.html')) {
    header('Content-Type: text/html; charset=utf-8');
    header('Cache-Control: no-cache, no-store, must-revalidate');
    readfile($root . $trimmed . '.html');
    return true;
}

// 3. Raíz -> index.html
if ($uriPath === '/' && is_file($root . '/index.html')) {
    header('Content-Type: text/html; charset=utf-8');
    readfile($root . '/index.html');
    return true;
}

http_response_code(404);
header('Content-Type: text/plain; charset=utf-8');
echo '404 Not Found';
return true;
