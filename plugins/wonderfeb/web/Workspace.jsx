import { projectFromTemplate } from './projectLanguage.mjs'
import { tr, projectTitle } from './i18n.mjs'
import NativeImport, { supportedFiles } from './NativeImport.jsx'
import { isNativeFile } from '../src/native-schema.mjs'
import { hostFetch } from './host.mjs'
import React, { useState, useRef } from 'react'
import {
  Archive,
  ArrowRight,
  Box,
  ChevronDown,
  ChevronRight,
  Circle,
  CircuitBoard,
  Copy,
  Cpu,
  Download,
  FileJson,
  Folder,
  FolderOpen,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  Terminal,
  Upload,
  Waypoints,
} from 'lucide-react'
import { newComponent, library } from '../src/projects.mjs'
import { output } from '../src/outputs.mjs'
import { importBoard } from '../src/kicad.mjs'
import { validate } from '../src/validate.mjs'
import { bounds } from '../src/geometry.mjs'
import { LocalForm, Modal, download, stamp, netNames } from './primitives.jsx'
import { shellSTL } from './enclosure.mjs'
import { strToU8, zipSync } from 'fflate'
import { fabrication } from '../src/gerber.mjs'

export async function api(path = '', method = 'GET', data, signal) {
  const res = await hostFetch('/api/projects' + path, {
    method,
    signal,
    headers: { 'Content-Type': 'application/json', 'X-WonderFeb': '1' },
    body: data ? JSON.stringify(data) : undefined,
  })
  const value = await res.json()
  if (!res.ok) throw Object.assign(Error(tr(value.error)), { status: res.status })
  return value
}
function PartIcon({ kind }) {
  if (kind === 'HOLE' || kind === 'VIA') return <Circle size={15} />
  if (kind === 'IC') return <Cpu size={16} />
  if (kind === 'DISPLAY') return <CircuitBoard size={16} />
  const d = {
    R: 'M1 10h4v-3h10v6H5v-3m10 0h4',
    C: 'M1 10h7M8 4v12M12 4v12M12 10h7',
    L: 'M1 10h2a2 3 0 1 1 4 0a2 3 0 1 1 4 0a2 3 0 1 1 4 0h4',
    HEADER: 'M2 6h16v8H2ZM6 10h.2M10 10h.2M14 10h.2',
    D: 'M1 10h5m0-4v8l7-4-7-4m7 0v8m0-4h6',
  }
  return (
    <svg
      viewBox="0 0 20 20"
      width="17"
      height="17"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.45"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={d[kind] || d.D} />
    </svg>
  )
}
export function Dialogs({
  cad,
  which,
  modal,
  project: p,
  onChange,
  fullProduct,

  restoreProduct,
  renameProduct,
  onSelect,
  selected,
  go,
  onMessage,
  mode,
  projects,
  refresh,
  open,
  history,
  issues,
  busy,
}) {
  const close = () => modal('')
  const [term, set] = useState('')
  const [pending, preview] = useState(null)
  const [arch, setArch] = useState(false)
  const [name, setName] = useState(
    which === 'copy' ? p.name + tr(' 副本') : which === 'rename' ? p.name : '',
  )
  const [template, setTemp] = useState('empty')
  const input = useRef(null)
  const handle =
    (fn) =>
    async (...args) => {
      try {
        await fn(...args)
      } catch (e) {
        onMessage(e.message)
      }
    }
  const create = async (next) => {
    if (busy) throw Error(tr('请等待保存完成'))
    await open(await api('', 'POST', next))
    close()
  }
  const importFile = handle(async (e) => {
    const file = e.target.files[0]
    if (!file) return
    e.target.value = ''
    if (isNativeFile(file.name)) return preview({ nativeFile: file })
    if (file.size > 16_000_000) throw Error(tr('导入文件不能超过 16 MB'))
    if (file.name.toLowerCase().endsWith('.kicad_pcb')) {
      preview(importBoard(await file.text(), file.name.slice(0, -10).slice(0, 95) || tr('KiCad 导入')))
      return
    }
    const raw = JSON.parse(await file.text())
    const data = raw.schemaVersion === 2 ? raw : validate(raw)
    await create({ ...data, name: data.name.slice(0, 95) + tr(' 导入') })
  })
  if (pending?.nativeFile)
    return (
      <NativeImport
        file={pending.nativeFile}
        close={() => preview(null)}
        submit={async (body) => {
          const result = await api('/geometry', 'POST', body)
          await open(result)
          close()
          return result
        }}
      />
    )
  if (pending)
    return (
      <Modal title={tr('导入 KiCad 板文件')} close={close} wide>
        <h3>{pending.project.name}</h3>
        <p className="muted">
          {pending.project.components.length}
          {tr(' 个对象 · ')}
          {pending.project.traces.length}
          {tr(' 条走线')}
        </p>
        {pending.warnings.map((s, i) => (
          <p key={i} className="notice">
            {s}
          </p>
        ))}
        <div className="dialogFoot">
          <button className="btn" onClick={() => preview(null)}>
            {tr('返回')}
          </button>
          <button className="btn primary" onClick={handle(() => create(pending.project))}>
            {tr('导入为新项目')}
          </button>
        </div>
      </Modal>
    )
  if (which === 'projects')
    return (
      <Modal title={tr('我的项目')} close={close} wide>
        <div className="row filters">
          <button className={'btn ' + (!arch ? 'active' : 'bare')} onClick={() => setArch(false)}>
            {tr('项目')}
          </button>
          <button className={'btn ' + (arch ? 'active' : 'bare')} onClick={() => setArch(true)}>
            {tr('归档')}
          </button>
          <div className="spacer" />
          <input type="file" hidden ref={input} accept={supportedFiles} onChange={importFile} />
          <button
            className="btn"
            title={tr('导入 STEP、IGES、BREP、WonderFeb JSON 或 KiCad 板文件')}
            onClick={() => input.current.click()}
          >
            <Upload />
            {tr('导入')}
          </button>
          <button className="btn primary" onClick={() => modal('new')}>
            <Plus />
            {tr('新建项目')}
          </button>
        </div>
        <div className="projectList">
          {projects
            .filter((o) => !!o.archived === arch)
            .map((o) => (
              <div key={o.id} className="row">
                <button
                  className="projectRow"
                  disabled={busy}
                  onClick={handle(async () => {
                    await open(o.id)
                    close()
                  })}
                >
                  <span className="tile">{o.id === p.id ? <FolderOpen /> : <Folder />}</span>
                  <span>
                    <b>
                      {projectTitle(o)}
                      {o.id === p.id && <em>{tr('当前')}</em>}
                    </b>
                    <small>
                      {o.boardCount === 1
                        ? o.width + ' × ' + o.depth + ' mm'
                        : o.boardCount + tr(' 块 PCB')}{' '}
                      · {o.enclosureCount}
                      {tr(' 套外壳 · ')}
                      {o.partCount}
                      {tr(' 个零件　·　')}
                      {stamp(o.updatedAt)}　·　v
                      {o.revision}
                    </small>
                  </span>
                </button>
                <button
                  className="btn icon bare"
                  title={arch ? tr('移出归档') : tr('归档项目')}
                  onClick={handle(async () => {
                    await api('/' + o.id + '/archive', 'POST', { archived: !arch })
                    await refresh()
                  })}
                >
                  {arch ? <RotateCcw /> : <Archive />}
                </button>
              </div>
            ))}
          {!projects.some((o) => !!o.archived === arch) && (
            <div className="empty">{tr('此处暂无项目')}</div>
          )}
        </div>
        <div className="dialogFoot">
          <button
            className="btn"
            disabled={busy}
            onClick={handle(async () => {
              const product = await api('/' + p.id + '/product?revision=' + p.revision)
              download(p.name + '.wonderfeb.json', JSON.stringify(product))
            })}
          >
            <Download />
            {tr('备份产品')}
          </button>
          <button className="btn" onClick={() => modal('rename')}>
            <Pencil />
            {tr('重命名当前项目')}
          </button>
          <button className="btn" onClick={() => modal('copy')}>
            <Copy />
            {tr('另存为副本')}
          </button>
        </div>
      </Modal>
    )
  if (['new', 'rename', 'copy'].includes(which))
    return (
      <Modal
        title={{ new: tr('新建项目'), rename: tr('重命名项目'), copy: tr('另存为副本') }[which]}
        close={close}
      >
        <LocalForm
          onSubmit={handle(async (e) => {
            e.preventDefault()
            if (!name.trim()) return
            if (which === 'rename') {
              await renameProduct(name.trim())
              close()
            } else
              await create(
                which === 'copy' ? { ...fullProduct, name } : projectFromTemplate(name, template),
              )
          })}
        >
          <label className="label">
            {tr('项目名称')}
            <input
              autoFocus
              required
              className="field"
              maxLength="100"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={tr('输入项目名称')}
            />
          </label>
          {which === 'new' && (
            <div className="templates">
              {[
                ['empty', tr('空白产品'), tr('从零开始，按需添加设计和装配体')],
                ['product-demo', tr('显示仪表 · 多板装配'), tr('两组双板模组、显示转接板和备选外壳')],
                ['mechanical', tr('纯机械设计'), tr('安装支架和装配体，无 PCB')],
                ['electronic', tr('纯电子设计'), tr('主控板与原理图，无外壳')],
                ['blank', tr('空白电路板'), tr('64 × 40 mm，可设置 2–32 层')],
                ['filter', tr('双通道低通滤波板'), tr('已布线，含阶跃仿真与外壳')],
                ['display', tr('显示模块板'), tr('布局示例，待布线与选型')],
                ['transistor', tr('NPN 反相器'), tr('5 V 偏置，适合 ngspice 直流扫描')],
              ].map(([key, title, desc]) => (
                <label key={key}>
                  <input
                    type="radio"
                    name="template"
                    checked={template === key}
                    onChange={() => setTemp(key)}
                  />
                  <span>
                    <b>{title}</b>
                    <small>{desc}</small>
                  </span>
                </label>
              ))}
            </div>
          )}
          <div className="dialogFoot">
            <button type="button" className="btn" onClick={close}>
              {tr('取消')}
            </button>
            <button className="btn primary" disabled={!name.trim()}>
              {which === 'rename' ? tr('保存') : tr('创建项目')}
            </button>
          </div>
        </LocalForm>
      </Modal>
    )
  if (which === 'history')
    return (
      <Modal title={tr('版本历史')} close={close} wide>
        <p className="muted">{tr('恢复后会新建一个版本，原有记录保留。')}</p>
        <div className="projectList">
          {history.map((h) => (
            <div key={h.revision} className="row version">
              <span className="mono">v{h.revision}</span>
              <div>
                <b>{h.author === 'WonderFeb' ? tr(h.note) : h.note}</b>
                <small>
                  {h.author}　·　{stamp(h.updatedAt)}
                </small>
              </div>
              <div className="spacer" />
              {h.revision === p.revision ? (
                <span className="green">{tr('当前版本')}</span>
              ) : (
                <button
                  disabled={busy}
                  className="btn"
                  onClick={handle(async () => {
                    await restoreProduct(h.revision)
                    onSelect(null)
                    close()
                  })}
                >
                  {tr('恢复')}
                </button>
              )}
            </div>
          ))}
        </div>
      </Modal>
    )
  if (which === 'library') {
    const add = (item) => {
      const { width: w, depth: d } = p.board
      const c = newComponent(p, item.index, w / 2, d / 2)
      const used = p.components.map(bounds)
      for (let i = 0; i < 500; i++) {
        const x = +(w / 2 + Math.cos(i * 2.4) * Math.sqrt(i) * 2).toFixed(2),
          y = +(d / 2 + Math.sin(i * 2.4) * Math.sqrt(i) * 2).toFixed(2)
        const b = bounds({ ...c, x, y })
        if (
          b.left > 1 &&
          b.top > 1 &&
          b.right < w - 1 &&
          b.bottom < d - 1 &&
          !used.some(
            (a) =>
              a.left < b.right + 2 &&
              a.right > b.left - 2 &&
              a.top < b.bottom + 2 &&
              a.bottom > b.top - 2,
          )
        ) {
          Object.assign(c, { x, y })
          break
        }
      }
      if (onChange({ ...p, components: [...p.components, c] }, tr('添加 ') + c.ref) === false) return
      if (!['pcb', 'schematic'].includes(mode) || ['HOLE', 'VIA'].includes(item.kind)) go('pcb')
      onSelect(c.ref)
      close()
      onMessage(c.ref + tr(' 已添加，可拖动放置'))
    }
    return (
      <Modal title={tr('添加元件')} close={close} wide>
        <label className="search">
          <Search size={16} />
          <input
            autoFocus
            placeholder={tr('搜索元件或型号')}
            value={term}
            onChange={(e) => set(e.target.value)}
          />
        </label>
        <div className="lib">
          {library
            .filter((c) =>
              (tr(c.label) + ' ' + c.label + ' ' + c.kind + ' ' + c.value)
                .toLowerCase()
                .includes(term.toLowerCase()),
            )
            .map((c) => (
              <button key={c.index} onClick={() => add(c)}>
                <span className="tile">
                  <PartIcon kind={c.kind} />
                </span>
                <span>
                  <b>{tr(c.label)}</b>
                  <small>
                    {c.value} · {c.pads.length}P
                  </small>
                </span>
                <Plus size={14} />
              </button>
            ))}
        </div>
        <p className="muted">{tr('通用封装，尺寸和焊盘可编辑。生产前请按实际器件手册复核。')}</p>
      </Modal>
    )
  }
  if (which === 'export') {
    const save = handle(async (type) => {
      if (type === 'json') {
        const data = await api('/' + p.id + '/product?revision=' + p.revision)
        download(p.name + '.wonderfeb.json', JSON.stringify(data))
      } else if (['base', 'lid'].includes(type)) download(p.name + '-' + type + '.stl', shellSTL(p, type))
      else if (type === 'gerber') {
        const entries = Object.entries(fabrication(p)).map(([name, s]) => [name, strToU8(s)])
        download(
          p.name + '-gerber.zip',
          new Blob([zipSync(Object.fromEntries(entries))], { type: 'application/zip' }),
        )
      } else {
        const [ext, data] = output(p, type)
        download(p.name + '.' + ext, data)
      }
      close()
    })
    return (
      <Modal title={tr('导出项目')} close={close} wide>
        <div className="lib">
          {[
            ['json', tr('工程备份'), 'WonderFeb JSON'],
            ['kicad', tr('KiCad 板文件'), '.kicad_pcb'],
            ['gerber', tr('Gerber 与钻孔'), tr('ZIP · 工程预览')],
            ['bom', tr('物料清单'), 'BOM · CSV'],
            ['positions', tr('贴片坐标'), 'XY · CSV'],
            ['spice', tr('线性仿真网表'), 'SPICE · CIR'],
            ['issues', tr('检查报告'), 'JSON'],
            ...(p.enclosure.enabled
              ? [
                  ['base', tr('外壳底座'), 'STL · mm'],
                  ['lid', tr('外壳上盖'), 'STL · mm'],
                ]
              : []),
          ].map(([key, title, desc]) => (
            <button key={key} onClick={() => save(key)}>
              <span className="tile">{key === 'json' ? <FileJson /> : <Download />}</span>
              <span>
                <b>{title}</b>
                <small>{desc}</small>
              </span>
            </button>
          ))}
        </div>
        <p className="notice">
          {tr(
            '当前有 {count} 项检查提示。板文件和加工图层使用简化封装，外壳未开接口孔。请先在专业工具中复核，再决定是否加工。',
            { count: issues.length },
          )}
        </p>
      </Modal>
    )
  }
  return null
}
