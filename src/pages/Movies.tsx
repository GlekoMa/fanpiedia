import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router'
import { SectionHead } from '@/components/bits'
import { movieLowerTitles, movieStats, movies } from '@/data/archive'
import {
  revealResultStart,
  useArchiveWindow,
  useStickyOffset,
} from '@/hooks/useArchiveWindow'
import type { Movie } from '@/types'

/** 分区标题块估算：pt-8 + 一行标题 + 行前间距；实际值由 measureElement 实测 */
const HEADING_ESTIMATE = 72
/** 单行高度估算：py-3.5 上下 + 一行片名 */
const ROW_ESTIMATE = 56
/** 标题块上下留白：原 pt-8 与 ul 的 mt-2，落在被测量的标题块上 */
const HEADING_PADDING_TOP = 32
const HEADING_PADDING_BOTTOM = 8

interface MovieHeadingItem {
  type: 'heading'
  key: string
  letter: string
  list: Movie[]
}

interface MovieRowItem {
  type: 'movie'
  key: string
  movie: Movie
}

type MovieItem = MovieHeadingItem | MovieRowItem

interface MovieSection {
  letter: string
  headingIndex: number
  lastRow: number
  count: number
}

/**
 * 从同一份 groups 一次派生窗口化需要的平铺序列：
 * headings + rows 共用一套下标，另存 letterToIndex 与「下标 -> 分区」。
 */
function buildArchive(groups: [string, Movie[]][]) {
  const items: MovieItem[] = []
  const sections: MovieSection[] = []
  const sectionOf: number[] = []
  const letterToIndex = new Map<string, number>()
  for (const [letter, list] of groups) {
    const headingIndex = items.length
    const sectionIndex = sections.length
    items.push({ type: 'heading', key: letter, letter, list })
    sectionOf.push(sectionIndex)
    letterToIndex.set(letter, headingIndex)
    for (const movie of list) {
      items.push({ type: 'movie', key: movie.id, movie })
      sectionOf.push(sectionIndex)
    }
    sections.push({ letter, headingIndex, lastRow: items.length - 1, count: list.length })
  }
  return { items, sections, sectionOf, letterToIndex }
}

export default function Movies() {
  const [q, setQ] = useState('')
  const navRef = useRef<HTMLElement | null>(null)
  const padding = useStickyOffset(navRef)

  /** 归一化关键词：只有它变了才重算结果，纯空格 / 仅改大小写既不重算也不会触发回位 */
  const kw = useMemo(() => q.trim().toLowerCase(), [q])

  const groups = useMemo<[string, Movie[]][]>(() => {
    let filtered = movies
    if (kw) {
      const lower = movieLowerTitles()
      filtered = movies.filter((m, i) => lower[i].includes(kw) || m.py.includes(kw))
    }
    const map = new Map<string, typeof filtered>()
    for (const m of filtered) {
      const arr = map.get(m.letter) ?? []
      arr.push(m)
      map.set(m.letter, arr)
    }
    return [...map.entries()].sort((a, b) => {
      if (a[0] === '#') return 1
      if (b[0] === '#') return -1
      return a[0].localeCompare(b[0])
    })
  }, [kw])

  const archive = useMemo(() => buildArchive(groups), [groups])
  const { items, sections, sectionOf, letterToIndex } = archive
  const empty = items.length === 0

  const getItemKey = useCallback((index: number) => items[index].key, [items])
  const estimateSize = useCallback(
    (index: number) => (items[index]?.type === 'heading' ? HEADING_ESTIMATE : ROW_ESTIMATE),
    [items],
  )
  const isTabbable = useCallback((index: number) => items[index]?.type === 'movie', [items])
  const win = useArchiveWindow({
    count: items.length,
    getItemKey,
    estimateSize,
    scrollPaddingStart: padding,
    isTabbable,
  })

  // 结果变短后如果结果区整体已滚出视口，把视口带回结果起点（不抢焦点）
  useLayoutEffect(() => {
    revealResultStart(win.getContainer() ?? document.getElementById('movies-empty'), padding)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 关键词没变（纯空格/大小写）就不用校正
  }, [kw])

  /** 跳到某个字母：落点按 sticky 导航实测高度留白，鼠标点击不抢焦点 */
  const jumpToLetter = (letter: string, focusHeading: boolean) => {
    const index = letterToIndex.get(letter)
    if (index === undefined) return
    win.scrollToIndex(index, 'start')
    win.revealKey(letter, { align: 'start', focus: focusHeading })
  }

  // 只把已挂载的行放回各自分区；分区本身按标题的绝对位置摆放，wrapper 不建立新的定位原点
  const mountedBySection = new Map<number, typeof win.rows>()
  for (const row of win.rows) {
    const sectionIndex = sectionOf[row.index]
    if (sectionIndex === undefined) continue
    const bucket = mountedBySection.get(sectionIndex)
    if (bucket) bucket.push(row)
    else mountedBySection.set(sectionIndex, [row])
  }
  const mountedSections = Array.from(mountedBySection.keys())
    .sort((a, b) => a - b)
    .map((sectionIndex) => {
      const section = sections[sectionIndex]
      const head = win.getLayout(section.headingIndex)
      const tail = win.getLayout(section.lastRow)
      return {
        section,
        head,
        height: Math.max(tail.top + tail.size - head.top, head.size),
        rows: mountedBySection.get(sectionIndex) ?? [],
      }
    })

  return (
    <div className="pb-4 pt-10 md:pt-16">
      <SectionHead en="Movies A–Z" zh="电影索引" count={movies.length} />

      <div className="flex flex-wrap items-center gap-3 py-4">
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="筛片名或拼音…"
          aria-label="筛选电影"
          className="h-11 w-full border border-ink-15 bg-transparent px-3 text-base outline-none transition-colors placeholder:text-ink-40 focus:border-signal focus-visible:outline-none md:w-72"
        />
      </div>

      {/* 字母导航 */}
      <nav
        ref={navRef}
        aria-label="字母索引"
        className="sticky top-14 z-20 -mx-4 flex flex-wrap gap-x-1 border-y border-ink-15 bg-paper/95 px-4 backdrop-blur-sm md:top-16 md:-mx-8 md:px-8"
      >
        {sections.map(({ letter }) => (
          <a
            key={letter}
            href="#/movies"
            aria-label={`跳到 ${letter === '#' ? '数字' : letter} 开头的电影`}
            onClick={(e) => {
              // HashRouter 会把 #letter-X 当成路由，这里拦下并手动滚动
              e.preventDefault()
              jumpToLetter(letter, false)
            }}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' && e.key !== ' ') return
              e.preventDefault()
              jumpToLetter(letter, true)
            }}
            className="flex h-11 min-w-11 items-center justify-center font-mono text-sm text-ink-60 transition-colors hover:text-signal focus-visible:text-signal"
          >
            {letter}
          </a>
        ))}
      </nav>

      {empty && (
        <p
          id="movies-empty"
          className="mt-6 border border-dashed border-ink-15 px-4 py-12 text-center text-sm text-ink-60"
        >
          没有匹配「{q}」的电影。
        </p>
      )}

      {!empty && (
        <div {...win.listHandlers} {...win.containerProps}>
          {mountedSections.map(({ section, head, height, rows }) => (
            <section
              key={section.letter}
              id={`letter-${section.letter === '#' ? 'num' : section.letter}`}
              className="scroll-mt-32"
              style={{ position: 'absolute', top: head.top, left: 0, width: '100%', height }}
            >
              <div
                data-index={section.headingIndex}
                ref={win.measureRef}
                style={{
                  position: 'absolute',
                  top: 0,
                  left: 0,
                  width: '100%',
                  paddingTop: HEADING_PADDING_TOP,
                  paddingBottom: HEADING_PADDING_BOTTOM,
                }}
              >
                <h2 className="flex items-baseline gap-3" tabIndex={-1}>
                  <span className="font-mono text-2xl text-signal">{section.letter}</span>
                  <span className="font-mono text-[11px] tabular-nums text-ink-40">
                    {section.count} 部
                  </span>
                </h2>
              </div>
              <ul>
                {rows.map((row) => {
                  const item = items[row.index]
                  if (!item || item.type !== 'movie') return null
                  const m = item.movie
                  const st = movieStats(m.id)
                  return (
                    <li
                      key={row.key}
                      data-index={row.index}
                      ref={win.measureRef}
                      style={{
                        position: 'absolute',
                        top: row.top - head.top,
                        left: 0,
                        width: '100%',
                      }}
                    >
                      <Link
                        to={`/movies/${m.id}`}
                        className="hl-parent group grid grid-cols-[1fr_auto] items-baseline gap-x-4 border-b border-ink-15 py-3.5"
                      >
                        <span className="min-w-0">
                          <span className="hl font-display text-lg md:text-xl">{m.title}</span>
                          <span className="ml-3 text-xs text-ink-60 md:text-sm">
                            {m.originalTitle && <span>{m.originalTitle}</span>}
                            {m.originalTitle && m.year && <span aria-hidden> · </span>}
                            {m.year && <span className="font-mono tabular-nums">{m.year}</span>}
                            {(m.originalTitle || m.year) && m.directors && m.directors.length > 0 && (
                              <span aria-hidden> · </span>
                            )}
                            {m.directors && m.directors.length > 0 && (
                              <span>{m.directors.map((d) => d.zh).join(' / ')}</span>
                            )}
                          </span>
                        </span>
                        <span className="shrink-0 text-right font-mono text-xs tabular-nums text-ink-60">
                          <span className="text-signal">{st.total}</span> 期
                          <span className="ml-2 hidden text-ink-40 sm:inline">
                            主聊 {st.main} · 提及 {st.mentioned}
                          </span>
                        </span>
                      </Link>
                    </li>
                  )
                })}
              </ul>
            </section>
          ))}
        </div>
      )}
    </div>
  )
}
