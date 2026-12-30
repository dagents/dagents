'use client'

/**
 * RunFiles —— 「运行期间改动的文件」（2026-12-26，产品走查）。
 *
 * Agent 把正文写进了项目目录（设计文档、审查报告…），节点产出只是一段摘要，
 * 此前界面上读不到。这一节按路径列出这次运行期间改动的文件，点开行内预览：
 * md 按渲染读、文本原样、「查看全文」走全屏；每行「复制路径」与「在文件管理器
 * 中显示」（走 DirectoryOpenButton 的 reveal）。other 类（图片、二进制、像密钥
 * 的文件）只列路径，不给预览。
 *
 * 口径是推断（修改时间落在运行时间段里），不装精确——标题旁的说明写明代价。
 * 如实的空态：目录已不在磁盘上 / 期间没有文件变动。清单读不到就整节不出现
 * （看结果、提意见的主流程不受影响）；没登记目录与登记已注销也不出这一节
 * （页头已经说了）。
 */
import { useEffect, useState } from 'react'
import { DirectoryOpenButton } from '@/components/directory-open-button'
import { Icon } from '@/components/icon'
import { MarkdownView } from '@/components/markdown-view'
import { ResultViewer } from '@/components/result-viewer'
import { useI18n } from '@/i18n'
import { formatBytes, formatDateTime, timeTitle } from '@/lib/format'
import {
  fetchRunFileContent,
  fetchRunFiles,
  runFileAbsolutePath,
  runFileKindBadge,
  type RunFile,
  type RunFileContent,
  type RunFilesResult,
} from '@/lib/run-files'
import './run-files.css'

type LoadedFile = RunFileContent | { error: string }

export function RunFiles({
  runId,
  directoryId,
  directoryPath,
}: {
  runId: string
  /** 这次运行登记的项目目录 id：行内「在文件管理器中显示」只传它。 */
  directoryId: string
  /** 页头已知的目录路径（登记被注销时为 null）：只用来拼「复制路径」。 */
  directoryPath: string | null
}): React.ReactElement | null {
  const { t } = useI18n()
  const [result, setResult] = useState<RunFilesResult | null>(null)
  const [expanded, setExpanded] = useState<string | null>(null)
  // 展开过的文件：path → 正文或读取失败的原因；取过即缓存
  const [loaded, setLoaded] = useState<Record<string, LoadedFile>>({})
  const [copied, setCopied] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    fetchRunFiles(runId).then(
      (r) => {
        if (!cancelled) setResult(r)
      },
      () => {
        /* 清单读不到 = 这一节不出现；看结果的主流程不受影响 */
      },
    )
    return () => {
      cancelled = true
    }
  }, [runId])

  const load = async (path: string): Promise<void> => {
    try {
      const content = await fetchRunFileContent(runId, path)
      setLoaded((m) => ({ ...m, [path]: content }))
    } catch (err) {
      setLoaded((m) => ({
        ...m,
        [path]: { error: err instanceof Error ? err.message : String(err) },
      }))
    }
  }

  const toggle = (file: RunFile): void => {
    const next = expanded === file.path ? null : file.path
    setExpanded(next)
    if (next !== null && !(file.path in loaded)) void load(file.path)
  }

  const copyPath = (file: RunFile): void => {
    const abs = runFileAbsolutePath(directoryPath, file.path)
    void navigator.clipboard?.writeText(abs).then(() => {
      setCopied(file.path)
      setTimeout(() => setCopied((cur) => (cur === file.path ? null : cur)), 1500)
    })
  }

  // 清单没回来 / 前提里没有可扫的目录：整节不出
  if (!result || !result.available) {
    if (result && !result.available && result.reason === 'directory_missing') {
      return (
        <section className="rd-files rd-files-empty" data-testid="run-files">
          <h2 className="rd-files-title">{t('运行期间改动的文件')}</h2>
          <p className="muted rd-files-note">
            {t('项目目录已不在磁盘上：{path}', { path: result.detail ?? '' })}
          </p>
        </section>
      )
    }
    return null
  }

  const { files, truncated } = result
  const preview = (file: RunFile): React.ReactNode => {
    const entry = loaded[file.path]
    if (!entry) return <p className="muted rd-files-note">{t('正在读取改动…')}</p>
    if ('error' in entry) {
      return (
        <p className="rd-file-error" role="alert">
          {t('读取失败：{error}', { error: entry.error })}{' '}
          <button type="button" className="rd-file-retry" onClick={() => void load(file.path)}>
            {t('再试一次')}
          </button>
        </p>
      )
    }
    const rendered = file.kind === 'markdown'
    return (
      <ResultViewer title={file.path} text={entry.text} markdown={rendered} mono={!rendered}>
        {rendered ? (
          <div className="rd-file-md" data-testid="run-file-rendered">
            <MarkdownView text={entry.text} className="md-report" />
          </div>
        ) : (
          <pre className="rd-file-pre">{entry.text}</pre>
        )}
        {entry.truncated ? (
          <p className="muted rd-files-note">{t('文件较大，只显示前面的部分')}</p>
        ) : null}
      </ResultViewer>
    )
  }

  return (
    <section className="rd-files" data-testid="run-files" aria-label={t('运行期间改动的文件')}>
      <div className="rd-files-head">
        <h2 className="rd-files-title">
          {t('运行期间改动的文件')}
          <span className="rd-files-count tnum">{files.length}</span>
        </h2>
        <span
          className="rd-files-hint muted"
          title={t(
            '按修改时间落在这次运行的时间段里推断：同一时段里你自己改的文件也会列进来；运行结束后被删掉或又改过的文件不会出现。',
          )}
        >
          <Icon name="info" className="ic-12" aria-hidden="true" />
          <span className="rd-files-hint-text">{t('按修改时间推断')}</span>
        </span>
      </div>
      {files.length === 0 ? (
        <p className="muted rd-files-note">{t('运行期间项目目录里没有文件变动')}</p>
      ) : (
        <ul className="rd-files-list">
          {files.map((file) => {
            const isOpen = expanded === file.path
            const previewable = file.kind !== 'other'
            return (
              <li key={file.path} className={`rd-file${isOpen ? ' open' : ''}`}>
                <div className="rd-file-row">
                  {previewable ? (
                    <button
                      type="button"
                      className="rd-file-main"
                      aria-expanded={isOpen}
                      onClick={() => toggle(file)}
                      data-testid="run-file-row"
                      title={file.path}
                    >
                      <FileLine file={file} />
                    </button>
                  ) : (
                    <span
                      className="rd-file-main is-static"
                      data-testid="run-file-row"
                      title={t('这类文件只列出路径，不提供预览')}
                    >
                      <FileLine file={file} />
                    </span>
                  )}
                  <span className="rd-file-meta tnum">
                    <span>{formatBytes(file.size)}</span>
                    <span title={timeTitle(file.modifiedAt)}>
                      {formatDateTime(file.modifiedAt)}
                    </span>
                  </span>
                  <span className="rd-file-actions">
                    <button
                      type="button"
                      className="mini-btn"
                      aria-label={copied === file.path ? t('已复制路径') : t('复制路径')}
                      title={copied === file.path ? t('已复制路径') : t('复制路径')}
                      onClick={() => copyPath(file)}
                      data-testid="run-file-copy"
                    >
                      <Icon
                        name={copied === file.path ? 'check' : 'copy'}
                        className="ic-12"
                        aria-hidden="true"
                      />
                    </button>
                    <DirectoryOpenButton
                      variant="icon"
                      directoryId={directoryId}
                      reveal={file.path}
                    />
                  </span>
                </div>
                {isOpen && previewable ? (
                  <div className="rd-file-preview" data-testid="run-file-preview">
                    {preview(file)}
                  </div>
                ) : null}
              </li>
            )
          })}
        </ul>
      )}
      {truncated ? (
        <p className="muted rd-files-note">{t('改动较多，只列出前 {n} 个', { n: files.length })}</p>
      ) : null}
    </section>
  )
}

/** 一行里「可点开的那一段」：展开箭头 + 类型角标 + 路径。 */
function FileLine({ file }: { file: RunFile }): React.ReactElement {
  return (
    <>
      <Icon name="chevronRight" className="ic-12 rd-file-chevron" aria-hidden="true" />
      <span className={`rd-file-badge k-${file.kind}`}>
        {runFileKindBadge(file.path, file.kind)}
      </span>
      <span className="rd-file-path">{file.path}</span>
    </>
  )
}

export default RunFiles
