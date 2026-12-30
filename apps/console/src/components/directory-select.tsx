'use client'

/**
 * DirectorySelect — 项目目录下拉 + 「添加目录」。
 *
 * 2026-12-29 用户反馈「项目目录不能放在设置中，用户使用路径太长了」：选目录的四个
 * 对话框（一句话生成 / 运行 / 定时 / Webhook）此前都只有一个下拉，想用一个没登记过
 * 的目录得：关对话框 → 设置 → 项目目录 → 添加目录 → 回来重开。现在下拉旁边就是
 * 「添加目录」，全程不离开对话框：
 *   - 网关跑在 Docker 里 → 直接弹手动输入（容器里没有系统选择框）；
 *   - 否则拉系统选择框；用户取消就什么都不做；
 *   - 网关说这台机器没有选择框程序（unavailable）或选择框拉不起来 → 转手动输入
 *     弹窗（ManualDirectoryModal，与设置页共用）——永远不给点了没反应的按钮；
 *   - 选到的路径已经登记过 → 不重复登记，直接选中那一条。
 * 添加成功交给调用方（onAdded：并进清单、选中、记忆）——清单与记忆键归各对话框所有。
 * 改名 / 删除仍在 设置 → 项目目录。
 */
import { useEffect, useState, type ReactNode } from 'react'
import { Icon } from '@/components/icon'
import { ManualDirectoryModal } from '@/components/manual-directory-modal'
import { useToast } from '@/components/toast'
import { useI18n } from '@/i18n'
import { fetchDeployment, type DeploymentKind } from '@/lib/deployment'
import {
  createDirectory,
  directoryOptionLabel,
  pickDirectoryDetailed,
  type Directory,
} from '@/lib/directories'
import './directory-select.css'

export interface DirectorySelectProps {
  /** 与外部 <label htmlFor> 配对（定时 / Webhook 对话框的写法）。 */
  id?: string
  /** 下拉框的样式类：各对话框基座不同（modal 里是 .input，画布对话框里是 .select）。 */
  className?: string
  ariaLabel?: string
  directories: readonly Directory[]
  value: string
  onChange: (id: string) => void
  /** 添加成功（或选到的是已登记的目录）：调用方并进清单并选中。 */
  onAdded: (dir: Directory) => void
  disabled?: boolean
  /** value 为 '' 时显示的那一项，例如「（无目录 — Agent 在网关目录运行）」。 */
  emptyOption?: ReactNode
  /** value 指向的登记已注销时的占位项（定时 / Webhook：沿用已保存的 id，如实标出来）。 */
  missingOption?: ReactNode
  /** 下拉框的 data-testid（各对话框既有 e2e 选择器）。 */
  testId?: string
  /** 「添加目录」按钮的 data-testid；缺省 dir-select-add。 */
  addTestId?: string
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

export function DirectorySelect(props: DirectorySelectProps): React.ReactElement {
  const { t } = useI18n()
  const toast = useToast()
  const {
    id,
    className,
    ariaLabel,
    directories,
    value,
    onChange,
    onAdded,
    disabled,
    emptyOption,
    missingOption,
    testId,
    addTestId,
  } = props
  // 选择框打开期间 + POST 在途
  const [adding, setAdding] = useState(false)
  // 手动输入路径弹窗（容器 / 没有选择框程序 / 选择框拉不起来时转到这里）
  const [manualOpen, setManualOpen] = useState(false)
  const [manualPath, setManualPath] = useState('')
  const [manualPending, setManualPending] = useState(false)
  const [manualError, setManualError] = useState<string | null>(null)
  const [manualNotice, setManualNotice] = useState<string | null>(null)
  // 网关的部署形态：容器里没有系统选择框，「添加目录」直接走手动输入。
  // null = 还没探到；点击时仍未落地就当场等一次（本地请求，毫秒级），不猜「本机」
  // 去拉一个弹不出来的选择框
  const [deployment, setDeployment] = useState<DeploymentKind | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    void fetchDeployment(controller.signal).then(setDeployment)
    return () => controller.abort()
  }, [])

  const missing = value !== '' && !directories.some((d) => d.id === value)

  function openManual(notice: string | null = null): void {
    setManualPath('')
    setManualError(null)
    setManualNotice(notice)
    setManualOpen(true)
  }

  /** 登记一个路径：已登记过就直接选中那一条，不重复 POST。 */
  async function register(path: string): Promise<void> {
    const existing = directories.find((d) => d.path === path)
    if (existing) {
      onAdded(existing)
      toast.info(t('这个目录已经登记过了，已帮你选中'))
      return
    }
    try {
      const created = await createDirectory({ path })
      onAdded(created)
      toast.success(t('已添加目录「{name}」', { name: created.name }))
    } catch (err) {
      toast.error(t('添加项目目录失败：{error}', { error: errorText(err) }))
    }
  }

  async function add(): Promise<void> {
    if (adding || manualOpen) return
    setAdding(true)
    try {
      await addInner()
    } finally {
      setAdding(false)
    }
  }

  async function addInner(): Promise<void> {
    try {
      const dep = deployment ?? (await fetchDeployment())
      setDeployment(dep)
      if (dep === 'docker') {
        openManual(t('Dagents 运行在容器里，没有系统文件夹选择框——直接填路径。'))
        return
      }
    } catch {
      /* 探不到部署形态：按本机试系统选择框，拉不起来还有 unavailable → 手动输入兜底 */
    }
    let pickedPath: string | null = null
    try {
      const picked = await pickDirectoryDetailed()
      if (picked.unavailable) {
        openManual(t('这台机器上没有可用的文件夹选择框，直接填路径登记。'))
      } else if (picked.path) {
        pickedPath = picked.path
      }
      // else：用户在系统选择框里取消了，什么都不做
    } catch (err) {
      openManual(t('系统文件夹选择框没能打开：{error}', { error: errorText(err) }))
    }
    if (pickedPath) await register(pickedPath)
  }

  /** 绝对路径的外形校验：POSIX 以 / 开头，Windows 以盘符开头。存在与否由网关在运行时才知道。 */
  function isAbsolutePath(path: string): boolean {
    return path.startsWith('/') || /^[A-Za-z]:[\\/]/.test(path)
  }

  async function submitManualPath(): Promise<void> {
    const path = manualPath.trim()
    if (!path || manualPending) return
    if (!isAbsolutePath(path)) {
      setManualError(t('请填绝对路径（以 / 开头；Windows 以盘符开头）'))
      return
    }
    setManualPending(true)
    const existing = directories.find((d) => d.path === path)
    if (existing) {
      // 已登记过：直接选中，弹窗收起
      onAdded(existing)
      toast.info(t('这个目录已经登记过了，已帮你选中'))
      setManualOpen(false)
      setManualPending(false)
      return
    }
    try {
      const created = await createDirectory({ path })
      onAdded(created)
      setManualOpen(false)
      toast.success(t('已添加目录「{name}」', { name: created.name }))
    } catch (err) {
      // 失败时弹窗保持打开，原因显示在输入框下面，用户改了再试
      setManualError(errorText(err))
    } finally {
      setManualPending(false)
    }
  }

  return (
    <>
      <span className="dir-select-row">
        <select
          id={id}
          className={className ?? 'input'}
          aria-label={ariaLabel}
          value={value}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
          data-testid={testId}
        >
          {emptyOption ? <option value="">{emptyOption}</option> : null}
          {missing && missingOption ? <option value={value}>{missingOption}</option> : null}
          {directories.map((d) => (
            <option key={d.id} value={d.id} title={d.path}>
              {directoryOptionLabel(d)}
            </option>
          ))}
        </select>
        <button
          type="button"
          className="btn btn-secondary btn-sm dir-select-add"
          title={t('添加新的项目目录')}
          aria-label={t('添加目录')}
          disabled={disabled || adding}
          onClick={() => void add()}
          data-testid={addTestId ?? 'dir-select-add'}
        >
          <Icon
            name={adding ? 'loader' : 'plus'}
            className={adding ? 'icon-spin ic-14' : 'ic-14'}
          />
          {adding ? t('添加中…') : t('添加目录')}
        </button>
      </span>
      {manualOpen ? (
        <ManualDirectoryModal
          value={manualPath}
          error={manualError}
          busy={manualPending}
          docker={deployment === 'docker'}
          notice={manualNotice}
          onChange={(v) => {
            setManualPath(v)
            if (manualError) setManualError(null)
          }}
          onCancel={() => (manualPending ? undefined : setManualOpen(false))}
          onSubmit={() => void submitManualPath()}
        />
      ) : null}
    </>
  )
}
