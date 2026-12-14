import { useCallback, useLayoutEffect, useMemo, useState } from 'react'
import { Link } from 'react-router'
import { SectionHead } from '@/components/bits'
import { directorLowerFields, directorMentionCount, directors, getDirectorMovies } from '@/data/archive'
import { revealResultStart, useArchiveWindow, useStickyOffset } from '@/hooks/useArchiveWindow'
import type { Director } from '@/types'

/** 单行高度估算：py-4 上下 + 一行标题；实际值由 measureElement 实测 */
const ROW_ESTIMATE = 62

/** 结果列表：只渲染窗口内的行，序号仍用完整结果里的下标 */
function DirectorResults({ list, padding }: { list: Director[]; padding: number }) {
  const getItemKey = useCallback((index: number) => list[index].id, [list])
  const estimateSize = useCallback(() => ROW_ESTIMATE, [])
  const win = useArchiveWindow({
    count: list.length,
    getItemKey,
    estimateSize,
    scrollPaddingStart: padding,
  })

  // 结果变短后如果列表整体已滚出视口，把视口带回结果起点（不抢焦点）
  useLayoutEffect(() => {
    revealResultStart(win.getContainer(), padding)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只在结果集变化时校正一次
  }, [list.length])

  return (
    <ul {...win.listHandlers} {...win.containerProps}>
      {win.rows.map((row) => {
        const d = list[row.index]
        if (!d) return null
        const mentions = directorMentionCount(d.id)
        const works = getDirectorMovies(d.id).length
        return (
          <li
            key={row.key}
            data-index={row.index}
            ref={win.measureRef}
            style={{ position: 'absolute', top: row.top, left: 0, width: '100%' }}
          >
            <Link
              to={`/directors/${encodeURIComponent(d.id)}`}
              className="hl-parent group grid grid-cols-[auto_1fr_auto] items-baseline gap-x-4 border-b border-ink-15 py-4 md:gap-x-6"
            >
              <span className="w-8 font-mono text-sm tabular-nums text-ink-40">
                {String(row.index + 1).padStart(2, '0')}
              </span>
              <span className="min-w-0">
                <span className="hl font-display text-lg md:text-xl">{d.zh}</span>
                {d.en && <span className="ml-3 text-xs text-ink-60 md:text-sm">{d.en}</span>}
              </span>
              <span className="shrink-0 text-right font-mono text-xs tabular-nums text-ink-60">
                {works} 部作品
                <span className="mx-1.5 text-ink-40" aria-hidden>·</span>
                提及 <span className="text-signal">{mentions}</span> 期
              </span>
            </Link>
          </li>
        )
      })}
    </ul>
  )
}

export default function Directors() {
  const [q, setQ] = useState('')
  const padding = useStickyOffset()

  const kw = useMemo(() => q.trim().toLowerCase(), [q])

  const sorted = useMemo(() => {
    let filtered = directors
    if (kw) {
      const lower = directorLowerFields()
      filtered = directors.filter(
        (d, i) => lower.zh[i].includes(kw) || (d.en ? lower.en[i].includes(kw) : false),
      )
    }
    return [...filtered].sort((a, b) => directorMentionCount(b.id) - directorMentionCount(a.id))
  }, [kw])

  const empty = sorted.length === 0
  useLayoutEffect(() => {
    if (!empty) return
    revealResultStart(
      document.getElementById('directors-empty'),
      padding,
    )
  }, [empty, padding])

  return (
    <div className="pb-4 pt-10 md:pt-16">
      <SectionHead en="Directors" zh="导演索引" count={directors.length} />
      <p className="py-4 text-sm text-ink-60">
        按作品被节目提及的期数排序。点名字查看 ta 的全部作品，以及提到这些作品的节目。
      </p>

      <div className="flex flex-wrap items-center gap-3 pb-4">
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="筛导演中文或外文名…"
          aria-label="筛选导演"
          className="h-11 w-full border border-ink-15 bg-transparent px-3 text-base outline-none transition-colors placeholder:text-ink-40 focus:border-signal focus-visible:outline-none md:w-72"
        />
      </div>

      {empty ? (
        <p
          id="directors-empty"
          className="border border-dashed border-ink-15 px-4 py-12 text-center text-sm text-ink-60"
        >
          没有匹配「{q}」的导演。
        </p>
      ) : (
        <DirectorResults list={sorted} padding={padding} />
      )}
    </div>
  )
}
