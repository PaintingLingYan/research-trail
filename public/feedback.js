// UI messages never expose raw command output, stack traces, or paths.
export function friendlyError(error) {
  const message = String(error?.message || error || '');
  if (/fetch|network|ECONN|网络|连接.*失败/i.test(message)) return '暂时无法连接本地服务，请重试；仍失败时重新打开研迹。';
  if (/身份验证|permission denied|publickey/i.test(message)) return '服务器身份验证未通过，请在本机检查登录配置后重试。';
  if (/timeout|超时/i.test(message)) return '读取超时，请稍后重试。';
  if (message.length <= 85 && /[\u4e00-\u9fff]/.test(message) && !/[\\/]|Traceback|Error:|\bat\s/i.test(message)) return message;
  return '操作未完成，请重试；仍失败时联系维护者检查本地服务。';
}
