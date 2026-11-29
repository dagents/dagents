'use client'

/**
 * DirectoriesTab — 设置页「项目目录」tab：项目目录的添加 / 改名 / 删除。
 *
 * 2026-11 随 Chat 会话面退役，从侧栏会话树（chat-history-tree.tsx）回迁到
 * 这里 —— 此前目录的改名/删除只有会话树的目录菜单一个入口。目录本身仍是
 * 运行的属性（run body `directoryId` → Agent 的工作目录）；「选目录」的入口
 * 在运行对话框与画布运行面板（各自的 <select>），本 tab 只管登记表的维护。
 *
 * 行为与会话树时期保持一致：
 *   - 添加：`pickDirectory()`（网关拉起系统原生目录选择框）→ `createDirectory`
 *   - 改名：行内输入框，Enter 确认（IME 组合态不触发）/ Esc 取消 / 失焦确认
 *   - 删除：alertdialog 二次确认 —— 初始焦点落在「取消」（键盘用户不会
 *     Enter 穿透到破坏性操作），请求在途时按钮禁用、弹窗保持到删除落定
 *
 * 增删改成功后直接更新本地列表（不重拉，表格不闪「加载中」）。样式全部复用
 * settings.css / shell.css 的既有原语（data 表 / mini-btn / modal）—— 零新增
 * CSS、零内联 style。数据经 BFF `/api/directories`（lib/directories.ts）。
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Icon } from '@/components/icon'
import { useToast } from '@/components/toast'
import { useI18n } from '@/i18n'
import { formatDateTime } from '@/lib/format'
import {
  createDirectory,
  deleteDirectory,
  fetchDirectories,
  pickDirectory,
  updateDirectory,
  type Directory,
} from '@/lib/directories'

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

export function DirectoriesTab(): React.ReactElement {
  const { t } = useI18n()
  const toast = useToast()
  const [directories, setDirectories] = useState<Directory[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  // 添加：系统目录选择框打开期间 + POST 在途
  const [adding, setAdding] = useState(false)
  // 行内改名：renamingId = 正在改名的目录；renamePending = PATCH 在途
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [renameValue, setRenameValue] = useState('')
  const [renamePending, setRenamePending] = useState(false)
  // 删除确认弹窗
  const [pendingDelete, setPendingDelete] = useState<Directory | null>(null)
  const [deletePending, setDeletePending] = useState(false)

  const load = useCallback(async (): Promise<void> => {
    setLoading(true)
    setError(null)
    try {
      setDirectories(await fetchDirectories())
    } catch (err) {
      setError(errorText(err))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  async function addDirectory(): Promise<void> {
    if (adding) return
    setAdding(true)
    try {
      const path = await pickDirectory()
      if (!path) return // 用户在系统选择框里取消了
      const created = await createDirectory({ path })
      setDirectories((prev) => [created, ...prev])
      toast.success(t('已添加目录「{name}」', { name: created.name }))
    } catch (err) {
      toast.error(t('添加项目目录失败：{error}', { error: errorText(err) }))
    } finally {
      setAdding(false)
    }
  }

  // IME 守卫：中文输入法里 Enter 是「上屏」不是「提交」。
  const renameComposingRef = useRef(false)
  // Enter/Esc 定性后输入框卸载仍可能补发一次 blur —— 已定性则不再提交。
  const renameSettledRef = useRef(false)

  function startRename(dir: Directory): void {
    renameSettledRef.current = false
    setRenamingId(dir.id)
    setRenameValue(dir.name)
  }

  function cancelRename(): void {
    renameSettledRef.current = true
    setRenamingId(null)
  }

  async function confirmRename(dir: Directory): Promise<void> {
    if (renameSettledRef.current) return
    renameSettledRef.current = true
    const name = renameValue.trim()
    setRenamingId(null)
    // 空名 = 取消；未改动不发请求。
    if (!name || name === dir.name) return
    setRenamePending(true)
    try {
      const updated = await updateDirectory(dir.id, { name })
      setDirectories((prev) => prev.map((d) => (d.id === dir.id ? updated : d)))
    } catch (err) {
      toast.error(t('重命名目录失败：{error}', { error: errorText(err) }))
    } finally {
      setRenamePending(false)
    }
  }

  async function confirmDelete(): Promise<void> {
    if (!pendingDelete || deletePending) return
    setDeletePending(true)
    try {
      await deleteDirectory(pendingDelete.id)
      setDirectories((prev) => prev.filter((d) => d.id !== pendingDelete.id))
      setPendingDelete(null)
    } catch (err) {
      // 失败时弹窗保持打开，用户可重试或取消。
      toast.error(t('删除目录失败：{error}', { error: errorText(err) }))
    } finally {
      setDeletePending(false)
    }
  }

  return (
    <section className="settings-section active" aria-label={t('项目目录')}>
      <div className="row-between mb-4">
        <div>
          <div className="card-title card-title-lg">{t('项目目录')}</div>
          <div className="muted mt-2 settings-sub">
            {t(
              '登记本机上的项目目录。运行工作流时可为 Agent 指定其中一个作为工作目录（读写文件、执行命令）。',
            )}
          </div>
        </div>
        <button
          type="button"
          className="btn btn-primary btn-sm"
          disabled={adding}
          onClick={() => void addDirectory()}
        >
          <Icon
            name={adding ? 'loader' : 'plus'}
            className={adding ? 'icon-spin ic-14' : 'ic-14'}
          />
          {t('+ 添加目录')}
        </button>
      </div>

      <div className="table-wrap">
        <table className="data settings-table settings-directories">
          <thead>
            <tr>
              <th className="col-name">{t('名称')}</th>
              <th className="col-path">{t('路径')}</th>
              <th className="col-status">{t('添加时间')}</th>
              <th className="col-actions">{t('操作')}</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr>
                <td colSpan={4} className="tc muted settings-empty">
                  {t('加载中…')}
                </td>
              </tr>
            ) : error ? (
              <tr>
                <td colSpan={4} className="tc settings-empty-danger">
                  {t('加载失败：{error}', { error })}
                  <div className="mt-2">
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => void load()}
                    >
                      {t('重试')}
                    </button>
                  </div>
                </td>
              </tr>
            ) : directories.length === 0 ? (
              <tr>
                <td colSpan={4} className="tc muted settings-empty">
                  {t('还没有项目目录。点击右上角「+ 添加目录」选择一个本地文件夹。')}
                </td>
              </tr>
            ) : (
              directories.map((dir) => {
                const renaming = renamingId === dir.id
                return (
                  <tr key={dir.id}>
                    <td>
                      {renaming ? (
                        <input
                          type="text"
                          className="input"
                          value={renameValue}
                          maxLength={256}
                          autoFocus
                          aria-label={t('目录名称')}
                          onChange={(e) => setRenameValue(e.target.value)}
                          onCompositionStart={() => {
                            renameComposingRef.current = true
                          }}
                          onCompositionEnd={() => {
                            renameComposingRef.current = false
                          }}
                          onBlur={() => void confirmRename(dir)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' && !renameComposingRef.current) {
                              e.preventDefault()
                              void confirmRename(dir)
                            }
                            if (e.key === 'Escape') {
                              e.preventDefault()
                              cancelRename()
                            }
                          }}
                        />
                      ) : (
                        <div className="tk-name">
                          <div className="nm">{dir.name}</div>
                        </div>
                      )}
                    </td>
                    <td>
                      <span className="mono settings-mono-url" title={dir.path}>
                        {dir.path}
                      </span>
                    </td>
                    <td>
                      <span className="mono t-xs">{formatDateTime(dir.createdAt)}</span>
                    </td>
                    <td>
                      <div className="tk-actions">
                        <button
                          type="button"
                          className="mini-btn"
                          aria-label={t('重命名目录「{name}」', { name: dir.name })}
                          title={t('重命名')}
                          disabled={renamePending || renaming}
                          onClick={() => startRename(dir)}
                        >
                          <Icon name="pencil" className="ic-12" />
                        </button>
                        <button
                          type="button"
                          className="mini-btn danger"
                          aria-label={t('删除目录「{name}」', { name: dir.name })}
                          title={t('删除')}
                          disabled={renamePending || renaming}
                          onClick={() => setPendingDelete(dir)}
                        >
                          <Icon name="close" className="ic-12" />
                        </button>
                      </div>
                    </td>
                  </tr>
                )
              })
            )}
          </tbody>
        </table>
      </div>

      <p className="muted mt-3 settings-note">
        {t(
          '「+ 添加目录」会打开系统原生的文件夹选择框（由本机网关拉起）。删除只移除 Dagents 里的登记，不会动磁盘上的文件。',
        )}
      </p>

      {pendingDelete ? (
        <DeleteDirectoryModal
          directory={pendingDelete}
          busy={deletePending}
          onCancel={() => setPendingDelete(null)}
          onConfirm={() => void confirmDelete()}
        />
      ) : null}
    </section>
  )
}

function DeleteDirectoryModal(props: {
  directory: Directory
  busy: boolean
  onCancel: () => void
  onConfirm: () => void
}): React.ReactElement {
  const { t } = useI18n()
  const { directory, busy, onCancel, onConfirm } = props
  return createPortal(
    <div
      className="modal-backdrop open"
      onClick={(e) => e.target === e.currentTarget && !busy && onCancel()}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !busy) {
          e.stopPropagation()
          onCancel()
        }
      }}
    >
      <div
        className="modal settings-del-modal"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="dir-del-title"
      >
        <div className="modal-head">
          <div className="title" id="dir-del-title">
            {t('删除目录')}
          </div>
        </div>
        <div className="modal-body">
          <p className="settings-del-body">
            {t('即将删除目录「{name}」。', { name: directory.name })}
          </p>
          <p className="muted mt-3 settings-note">
            {t(
              '只会移除 Dagents 中的目录登记，磁盘上的文件不会被删除；引用该目录的历史运行记录会保留。',
            )}
          </p>
        </div>
        <div className="modal-foot">
          {/* autoFocus 落在安全的「取消」上 —— 键盘用户不会 Enter 穿透到删除。 */}
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            autoFocus
            disabled={busy}
            onClick={onCancel}
          >
            {t('取消')}
          </button>
          <button
            type="button"
            className="btn btn-danger btn-sm"
            disabled={busy}
            onClick={onConfirm}
          >
            {busy ? t('删除中…') : t('确认删除')}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
