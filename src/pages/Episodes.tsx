import { useCallback, useLayoutEffect, useMemo, useState } from 'react'
import { Link } from 'react-router'
import { EpNo, SectionHead } from '@/components/bits'
import {
  byDateDesc,
  epLabel,
  episodes,
  getGuest,
  getMovie,
  movieLowerTitle,
  seriesGroup,
  seriesLabel,
} from '@/data/archive'
import { revealResultStart, useArchiveWindow, useStickyOffset } from '@/hooks/useArchiveWindow'

type SortKey = 'desc' | 'asc'
type SeriesFilter = 'all' | 'main' | 'ma' | 'er' | 'other'

/**
 * 行高在三个断点下差得很多（标题换行、主聊行、嘉宾列 1024px 才显示），所以估值按断点取。
 * 这里读的是**调用时**的视口宽度，而不是渲染时存下来的值：估值只在重建测量时被调用，
 * 那一刻视口已经是新宽度；函数身份恒定，就不会出现"宽度失效先按旧估值重建、随后
 * React 提交新估值"把锚点校正冲掉的时序问题。三个断点边界（768/1024）都同时改变
 * 容器宽度，必然触发 hook 的宽度失效，所以读到的值不会和布局不同步。
 */
const estimateRowHeight = () => {
  const width = window.innerWidth
  return width < 768 ? 130 : width < 1024 ? 106 : 96
}

export default function Episodes() {
  const [sort, setSort] = useState<SortKey>('desc')
  const [q, setQ] = useState('')
  const [series, setSeries] = useState<SeriesFilter>('all')
  const padding = useStickyOffset()

  /** 归一化关键词：纯空格 / 大小写变化既不重算结果，也不会触发回位 */
  const kw = useMemo(() => q.trim().toLowerCase().replace(/[.\s]/g, ''), [q])

  const list = useMemo(() => {
    const filtered = episodes.filter((e) => {
      if (series !== 'all' && seriesGroup(e.series) !== series) return false
      if (!kw) return true
      if (
        e.title.toLowerCase().includes(kw) ||
        epLabel(e).toLowerCase().replace(/[.\s·]/g, '').includes(kw)
      )
        return true
      return e.movies.some((em) => {
        const title = movieLowerTitle(em.movieId)
        return title !== undefined && title.includes(kw)
      })
    })
    return filtered.sort((a, b) => (sort === 'desc' ? byDateDesc(a, b) : byDateDesc(b, a)))
  }, [kw, series, sort])

  const getItemKey = useCallback((index: number) => list[index].id, [list])
  const win = useArchiveWindow({
    count: list.length,
    getItemKey,
    estimateSize: estimateRowHeight,
    scrollPaddingStart: padding,
  })

  // 结果变短后如果结果区整体已滚出视口，把视口带回结果起点（不抢焦点）
  useLayoutEffect(() => {
    revealResultStart(win.getContainer() ?? document.getElementById('episodes-empty'), padding)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只在结果集变化时校正一次
  }, [list.length])

  return (
    <div className="pb-4 pt-10 md:pt-16">
      <SectionHead en="Episodes" zh="节目目录" count={list.length} />

      <div className="flex flex-wrap items-center gap-3 py-4">
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="筛期号、标题或片名…"
          aria-label="筛选节目"
          className="h-11 w-full border border-ink-15 bg-transparent px-3 text-base outline-none transition-colors placeholder:text-ink-40 focus:border-signal focus-visible:outline-none"
        />
        <div className="flex items-center gap-2 font-mono text-xs" role="group" aria-label="系列筛选">
          {(
            [
              ['all', '全部'],
              ['main', '长节目'],
              ['ma', '马后炮'],
              ['er', '耳旁风'],
              ['other', '其他内容'],
            ] as const
          ).map(([k, label]) => (
            <button
              key={k}
              type="button"
              onClick={() => setSeries(k)}
              aria-pressed={series === k}
              className={`h-11 border px-3 transition-colors ${
                series === k
                  ? 'border-ink bg-ink text-paper'
                  : 'border-ink-15 text-ink-60 hover:border-ink hover:text-ink'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-2 font-mono text-xs" role="group" aria-label="排序">
          <span className="text-ink-60">日期</span>
          {(['desc', 'asc'] as const).map((k) => (
            <button
              key={k}
              type="button"
              onClick={() => setSort(k)}
              aria-pressed={sort === k}
              className={`h-11 border px-3 transition-colors ${
                sort === k
                  ? 'border-ink bg-ink text-paper'
                  : 'border-ink-15 text-ink-60 hover:border-ink hover:text-ink'
              }`}
            >
              {k === 'desc' ? '新 → 旧' : '旧 → 新'}
            </button>
          ))}
        </div>
      </div>

      {list.length === 0 ? (
        <p
          id="episodes-empty"
          className="border border-dashed border-ink-15 px-4 py-12 text-center text-sm text-ink-60"
        >
          没有匹配「{q}」的节目。
        </p>
      ) : (
        <ul {...win.listHandlers} {...win.containerProps}>
          {win.rows.map((row) => {
            const e = list[row.index]
            if (!e) return null
            const mainTitles = e.movies
              .filter((m) => m.role === 'main')
              .map((m) => getMovie(m.movieId)?.title)
              .filter(Boolean)
              .join(' / ')
            return (
              <li
                key={row.key}
                data-index={row.index}
                ref={win.measureRef}
                style={{ position: 'absolute', top: row.top, left: 0, width: '100%' }}
              >
                <Link
                  to={`/episodes/${e.id}`}
                  className="hl-parent group grid grid-cols-[auto_1fr_auto] items-baseline gap-x-4 border-b border-ink-15 py-4 md:grid-cols-[5.5rem_1fr_auto_auto] md:gap-x-6"
                >
                  <EpNo episode={e} className="text-sm" />
                  <span className="min-w-0">
                    <span className="hl font-display text-lg leading-snug md:text-xl">{e.title}</span>
                    {mainTitles && (
                      <span className="mt-1 block truncate text-xs text-ink-60 md:text-sm">
                        主聊：{mainTitles}
                      </span>
                    )}
                    {seriesGroup(e.series) !== 'main' && (
                      <span className="mt-1 block truncate font-mono text-[11px] uppercase tracking-[0.15em] text-ink-40">
                        {seriesLabel(e.series)}
                      </span>
                    )}
                  </span>
                  <span className="hidden max-w-[10rem] truncate text-xs text-ink-60 lg:block">
                    {e.guests
                      .filter((g) => g.guestId !== '波米')
                      .map((g) => getGuest(g.guestId)?.name)
                      .filter(Boolean)
                      .join('、')}
                  </span>
                  <span className="text-right font-mono text-xs tabular-nums text-ink-60">
                    {e.date}
                  </span>
                </Link>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
