/**
 * 全站前置拦截：把不该公开的目录挡掉。
 * - /_watch 是站点变更档案（日志、快照、状态），只应留在仓库里
 * - 隐藏文件与 functions 源码同理
 */
export async function onRequest(context) {
  const { pathname } = new URL(context.request.url);
  if (pathname.startsWith('/_watch') || pathname.startsWith('/functions') || /\/\.[^/]/.test(pathname)) {
    return new Response('Not Found', { status: 404, headers: { 'Cache-Control': 'no-store' } });
  }
  return context.next();
}
