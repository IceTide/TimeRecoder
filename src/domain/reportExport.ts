export type ExportKind = 'markdown' | 'csv' | 'png' | 'pdf'

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1500)
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    try {
      const ta = document.createElement('textarea')
      ta.value = text
      ta.style.position = 'fixed'
      ta.style.opacity = '0'
      document.body.appendChild(ta)
      ta.select()
      const ok = document.execCommand('copy')
      ta.remove()
      return ok
    } catch {
      return false
    }
  }
}

export function getThemeBgHex(): string {
  const theme = document.documentElement.dataset.theme
  return theme === 'light' ? '#F5F5F7' : '#141416'
}

export interface ExportOptions {
  kind: ExportKind
  node?: HTMLElement | null
  markdown?: string
  csv?: string
  fileBase: string
}

export async function exportReport({ kind, node, markdown = '', csv = '', fileBase }: ExportOptions): Promise<void> {
  if (kind === 'markdown') {
    downloadBlob(new Blob([`\uFEFF${markdown}`], { type: 'text/markdown;charset=utf-8' }), `${fileBase}.md`)
    return
  }
  if (kind === 'csv') {
    downloadBlob(new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8' }), `${fileBase}.csv`)
    return
  }
  if (!node) throw new Error('报告内容节点不存在')
  const isLight = document.documentElement.dataset.theme === 'light'
  const bg = getThemeBgHex()
  const cardBg = isLight ? '#FFFFFF' : '#1C1C1E'
  const [{ default: html2canvas }, jspdfMod] = await Promise.all([
    import('html2canvas'),
    kind === 'pdf' ? import('jspdf') : Promise.resolve(null),
  ])
  const canvas = await html2canvas(node, {
    scale: 2,
    useCORS: true,
    logging: false,
    backgroundColor: bg,
    onclone: (clonedDoc) => {
      const style = clonedDoc.createElement('style')
      style.textContent = `
        .recharts-tooltip-wrapper { display: none !important; }
        .report-sheet { background: ${bg} !important; backdrop-filter: none !important; }
        .report-sheet .card { background: ${cardBg} !important; backdrop-filter: none !important; }
      `
      clonedDoc.head.appendChild(style)
    },
  })

  if (kind === 'png') {
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
    if (!blob) throw new Error('PNG 编码失败')
    downloadBlob(blob, `${fileBase}.png`)
  } else {
    const { jsPDF } = jspdfMod!
    const pdf = new jsPDF({
      orientation: canvas.width >= canvas.height ? 'landscape' : 'portrait',
      unit: 'px',
      format: [canvas.width, canvas.height],
      compress: true,
    })
    pdf.addImage(canvas.toDataURL('image/png'), 'PNG', 0, 0, canvas.width, canvas.height)
    pdf.save(`${fileBase}.pdf`)
  }
}
