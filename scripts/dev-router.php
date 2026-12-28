<?php
/**
 * Router ligero para el servidor PHP de desarrollo local (php -S 127.0.0.1:8000 scripts/dev-router.php)
 * Emula las URLs limpias sin .html definidas en .htaccess (ej. /portal-clientes -> /portal-clientes.html).
 */
$uriPath = parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH) ?: '/';
$root = dirname(__DIR__);
$fullPath = $root . $uriPath;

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

return false;
