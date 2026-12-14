// 数据层：加载解析好的真实数据并建立倒排索引
// 数据源：听友维护的反派影评 RSS（长节目 + 马后炮 + 耳旁风）+ 豆瓣 credits 导演信息
import raw from '@/data/generated/archive.json'
import type { Director, Episode, Guest, Movie, MovieAppearance } from '@/types'

export const episodes = raw.episodes as Episode[]
export const movies = raw.movies as Movie[]
export const guests = raw.guests as Guest[]
export const directors = raw.directors as Director[]

const movieMap = new Map(movies.map((m) => [m.id, m]))
const guestMap = new Map(guests.map((g) => [g.id, g]))
const episodeMap = new Map(episodes.map((e) => [e.id, e]))
const directorMap = new Map(directors.map((d) => [d.id, d]))

export const getMovie = (id: string) => movieMap.get(id)
export const getGuest = (id: string) => guestMap.get(id)
export const getEpisode = (id: string) => episodeMap.get(id)
export const getDirector = (id: string) => directorMap.get(id)

/** 期号展示标签：No.239 / SP.009 / MA.146 / ER.100 */
export function epLabel(e: Episode): string {
  if (e.series === 'ma') return `MA.${String(e.no ?? 0).padStart(3, '0')}`
  if (e.series === 'ma-sp') return `MA·SP.${String(e.sp ?? 0).padStart(2, '0')}`
  if (e.series === 'ma-x') return 'MA·番外'
  if (e.series === 'er') return `ER.${String(e.no ?? 0).padStart(3, '0')}`
  if (e.series === 'er-sp') return `ER·SP.${String(e.sp ?? 0).padStart(2, '0')}`
  if (e.series === 'er-zt') return `杂谈.${String(e.no ?? 0).padStart(2, '0')}`
  if (e.series === 'er-x') return 'ER·番外'
  if (e.no != null) return `No.${e.no}`
  if (e.sp != null) return `SP.${String(e.sp).padStart(3, '0')}`
  return '特别期'
}

/** 系列中文名 */
export function seriesLabel(s: Episode['series']): string {
  switch (s) {
    case 'ma':
      return '马后炮'
    case 'er':
      return '耳旁风'
    case 'ma-sp':
    case 'ma-x':
    case 'er-sp':
    case 'er-zt':
    case 'er-x':
    case 'sp':
      return '其他内容'
    default:
      return '长节目'
  }
}

/** 系列分组（筛选器用）：main / ma / er / other */
export function seriesGroup(s: Episode['series']): 'main' | 'ma' | 'er' | 'other' {
  if (s === 'main') return 'main'
  if (s === 'er') return 'er'
  if (s === 'ma') return 'ma'
  return 'other'
}

/** 按上线日期排序（新→旧） */
export function byDateDesc(a: Episode, b: Episode): number {
  return b.date.localeCompare(a.date)
}

// ============================================================
// 预计算索引
// 电影页 / 导演页会在一次渲染里问上千次「这部电影几期」「这位导演几期」，
// 每次都全表扫描会把页面拖到秒级，所以这里一次性建好只读索引，之后全部 O(1) 查表。
// 懒初始化：第一次调用相关函数时才建，不影响首屏无关页面。
// ============================================================

interface MovieStatEntry {
  main: number
  mentioned: number
  total: number
}

const EMPTY_MOVIES: Movie[] = []

let indexBuilt = false
/** movieId -> 出现记录（已按日期新→旧） */
const movieAppearanceIndex = new Map<string, MovieAppearance[]>()
/** movieId -> 出现次数 */
const movieStatIndex = new Map<string, MovieStatEntry>()
/** 导演 id（中文名）-> 在库作品（已按年份新→旧） */
const directorMovieIndex = new Map<string, Movie[]>()
/** 导演 id（中文名）-> 作品被提及的期数（按 episodes 原始顺序） */
const directorEpisodeIndex = new Map<string, Set<Episode>>()

function buildIndexes() {
  indexBuilt = true

  // 一次遍历 episodes：电影出现记录、电影统计、导演提及期数
  for (const ep of episodes) {
    for (const em of ep.movies) {
      const apps = movieAppearanceIndex.get(em.movieId)
      if (apps) apps.push({ episode: ep, role: em.role })
      else movieAppearanceIndex.set(em.movieId, [{ episode: ep, role: em.role }])

      const st = movieStatIndex.get(em.movieId) ?? { main: 0, mentioned: 0, total: 0 }
      st.total++
      if (em.role === 'main') st.main++
      else if (em.role === 'mentioned') st.mentioned++
      movieStatIndex.set(em.movieId, st)

      const directors = movieMap.get(em.movieId)?.directors
      if (directors) {
        for (const d of directors) {
          const eps = directorEpisodeIndex.get(d.zh)
          if (eps) eps.add(ep)
          else directorEpisodeIndex.set(d.zh, new Set([ep]))
        }
      }
    }
  }

  // 倒排索引的日期排序（与旧的「先收集再 sort」一致：稳定排序，同日保持 episodes 顺序）
  for (const apps of movieAppearanceIndex.values()) {
    apps.sort((a, b) => byDateDesc(a.episode, b.episode))
  }

  // 一次遍历 movies：导演 id -> 作品（保持 movies 原始顺序，供稳定排序）
  for (const m of movies) {
    if (!m.directors) continue
    const seen = new Set<string>()
    for (const d of m.directors) {
      if (seen.has(d.zh)) continue
      seen.add(d.zh)
      const list = directorMovieIndex.get(d.zh)
      if (list) list.push(m)
      else directorMovieIndex.set(d.zh, [m])
    }
  }
  for (const list of directorMovieIndex.values()) {
    list.sort((a, b) => (b.year ?? 0) - (a.year ?? 0))
  }
}

function ensureIndexes() {
  if (!indexBuilt) buildIndexes()
}

/** 一部电影的全部出现记录（新→旧） */
export function getMovieAppearances(movieId: string): MovieAppearance[] {
  ensureIndexes()
  return movieAppearanceIndex.get(movieId)?.slice() ?? []
}

/** 一位嘉宾出场的全部期数（新→旧） */
export function getGuestEpisodes(guestId: string): Episode[] {
  const out: Episode[] = []
  for (const ep of episodes) {
    if (ep.guests.some((g) => g.guestId === guestId)) out.push(ep)
  }
  return out.sort(byDateDesc)
}

/** 一位导演的全部在库作品（按年份新→旧，无年份排后）。返回的是只读索引，请勿原地修改。 */
export function getDirectorMovies(directorId: string): Movie[] {
  ensureIndexes()
  return directorMovieIndex.get(directorId) ?? EMPTY_MOVIES
}

/** 一位导演的作品被提及的全部节目（新→旧，含每期涉及的作品） */
export function getDirectorEpisodes(directorId: string): { episode: Episode; films: Movie[] }[] {
  ensureIndexes()
  const hinted = directorEpisodeIndex.get(directorId)
  if (!hinted || hinted.size === 0) return []
  const filmIds = new Set(getDirectorMovies(directorId).map((m) => m.id))
  const out: { episode: Episode; films: Movie[] }[] = []
  for (const ep of hinted) {
    const hits = ep.movies.filter((em) => filmIds.has(em.movieId))
    if (hits.length > 0) {
      out.push({
        episode: ep,
        films: hits.map((h) => movieMap.get(h.movieId)!).filter(Boolean),
      })
    }
  }
  return out.sort((a, b) => byDateDesc(a.episode, b.episode))
}

/** 导演热度：其作品被提及的总期数 */
export function directorMentionCount(directorId: string): number {
  ensureIndexes()
  return directorEpisodeIndex.get(directorId)?.size ?? 0
}

/** 电影出现统计 */
export function movieStats(movieId: string) {
  ensureIndexes()
  const st = movieStatIndex.get(movieId)
  return {
    main: st?.main ?? 0,
    mentioned: st?.mentioned ?? 0,
    total: st?.total ?? 0,
  }
}

/** 嘉宾出场数 */
export function guestCount(guestId: string): number {
  let n = 0
  for (const ep of episodes) if (ep.guests.some((g) => g.guestId === guestId)) n++
  return n
}

/** 全站统计 */
export function siteStats() {
  const mentionCount = episodes.reduce((n, e) => n + e.movies.length, 0)
  return {
    episodes: episodes.length,
    movies: movies.length,
    guests: guests.length,
    mentions: mentionCount,
    directors: directors.length,
    main: episodes.filter((e) => seriesGroup(e.series) === 'main').length,
    ma: episodes.filter((e) => seriesGroup(e.series) === 'ma').length,
    er: episodes.filter((e) => seriesGroup(e.series) === 'er').length,
    other: episodes.filter((e) => seriesGroup(e.series) === 'other').length,
  }
}

// ============================================================
// 归一化搜索字段
// 列表页每敲一个键都要匹配 4000 部电影 / 2000 位导演，逐条 toLowerCase 是纯浪费。
// 这里懒初始化、整站共用；数组顺序与 movies / directors 一一对应。
// ============================================================

let movieLowerTitlesCache: string[] | null = null
let movieIndexCache: Map<string, number> | null = null
let directorLowerFieldsCache: { zh: string[]; en: string[] } | null = null

/** 小写片名，按 movies 顺序 */
export function movieLowerTitles(): string[] {
  return (movieLowerTitlesCache ??= movies.map((m) => m.title.toLowerCase()))
}

/** 按 movieId 取小写片名（未收录返回 undefined） */
export function movieLowerTitle(movieId: string): string | undefined {
  const index = (movieIndexCache ??= new Map(movies.map((m, i) => [m.id, i])))
  const i = index.get(movieId)
  return i === undefined ? undefined : movieLowerTitles()[i]
}

/** 小写中文名 / 外文名（无外文名给空串），按 directors 顺序 */
export function directorLowerFields(): { zh: string[]; en: string[] } {
  return (directorLowerFieldsCache ??= {
    zh: directors.map((d) => d.zh.toLowerCase()),
    en: directors.map((d) => (d.en ? d.en.toLowerCase() : '')),
  })
}

// ============================================================
// 全局搜索：电影（片名/拼音）、嘉宾、节目（标题/期号）
// ============================================================

export interface SearchResults {
  movies: Movie[]
  guests: Guest[]
  directors: Director[]
  episodes: Episode[]
}

export function searchAll(query: string): SearchResults {
  const q = query.trim().toLowerCase()
  if (!q) return { movies: [], guests: [], directors: [], episodes: [] }
  const hit = (s: string) => s.toLowerCase().includes(q)
  return {
    movies: movies.filter(
      (m) => hit(m.title) || hit(m.py) || (m.originalTitle && hit(m.originalTitle)),
    ),
    guests: guests.filter((g) => hit(g.name)),
    directors: directors.filter((d) => hit(d.zh) || (d.en && hit(d.en))),
    episodes: episodes.filter((e) => {
      if (hit(e.title)) return true
      const q2 = q.replace(/[.\s]/g, '')
      const label = epLabel(e).toLowerCase().replace(/[.\s·]/g, '')
      if (label === q2) return true
      // 支持 "ma146"、"no239"、"239" 直接命中
      if (/^(ma|no|sp)?\d{1,3}$/.test(q2)) {
        const num = parseInt(q2.replace(/^(ma|no|sp)/, ''), 10)
        return e.no === num || e.sp === num
      }
      return false
    }),
  }
}
