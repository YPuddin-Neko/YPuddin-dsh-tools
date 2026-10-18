/** Shell jobs use a short UUID in 0.2.1; retained logs also contain numeric ids. */
export const SHELL_JOB_ID_SOURCE = '(?:bash|pwsh)-(?:[0-9a-f]{16}|[0-9]+)'

export function isShellJobId(value: string): boolean {
  return new RegExp(`^${SHELL_JOB_ID_SOURCE}$`).test(value)
}
