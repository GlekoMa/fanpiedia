// 数据层：加载解析好的真实数据并建立倒排索引
// 数据源：听友维护的反派影评 RSS（长节目 + 马后炮 + 耳旁风）+ 豆瓣 credits 导演信息
import { pinyin } from 'pinyin-pro'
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

/** 一部电影的全部出现记录（新→旧） */
export function getMovieAppearances(movieId: string): MovieAppearance[] {
  const out: MovieAppearance[] = []
  for (const ep of episodes) {
    for (const em of ep.movies) {
      if (em.movieId === movieId) out.push({ episode: ep, role: em.role })
    }
  }
  return out.sort((a, b) => byDateDesc(a.episode, b.episode))
}

/** 一位嘉宾出场的全部期数（新→旧） */
export function getGuestEpisodes(guestId: string): Episode[] {
  const out: Episode[] = []
  for (const ep of episodes) {
    if (ep.guests.some((g) => g.guestId === guestId)) out.push(ep)
  }
  return out.sort(byDateDesc)
}

/** 一位导演的全部在库作品（按年份新→旧，无年份排后） */
export function getDirectorMovies(directorId: string): Movie[] {
  const out = movies.filter((m) => m.directors?.some((d) => d.zh === directorId))
  return out.sort((a, b) => (b.year ?? 0) - (a.year ?? 0))
}

/** 一位导演的作品被提及的全部节目（新→旧，含每期涉及的作品） */
export function getDirectorEpisodes(directorId: string): { episode: Episode; films: Movie[] }[] {
  const filmIds = new Set(getDirectorMovies(directorId).map((m) => m.id))
  const out: { episode: Episode; films: Movie[] }[] = []
  for (const ep of episodes) {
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
  return getDirectorEpisodes(directorId).length
}

/** 电影出现统计 */
export function movieStats(movieId: string) {
  const apps = getMovieAppearances(movieId)
  return {
    main: apps.filter((a) => a.role === 'main').length,
    mentioned: apps.filter((a) => a.role === 'mentioned').length,
    total: apps.length,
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
// 全局搜索：电影（片名/拼音）、嘉宾、节目（标题/期号）
// ============================================================

export interface SearchScores {
  movies: number
  guests: number
  directors: number
  episodes: number
}

export interface SearchResults {
  movies: Movie[]
  guests: Guest[]
  directors: Director[]
  episodes: Episode[]
  /** 各组首条的匹配等级，用于跨分类排序（无结果时为 Infinity） */
  topScores: SearchScores
}

interface Scored<T> {
  item: T
  score: number
}

/** 匹配等级：完全一致 < 前缀 < 词首 < 子串 */
const RANK_EXACT = 0
const RANK_PREFIX = 10
const RANK_WORD = 20
const RANK_SUBSTRING = 30
const RANK_EPISODE_TITLE = 40

const CJK_RE = /[\u3400-\u9fff\uf900-\ufaff]/

/** 搜索归一化：小写、去变音符号，只保留字母数字（去掉间隔号、空格、引号等） */
function normalizePy(s: string): string {
  return s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]/g, '')
}

interface PinyinIndex {
  /** 归一化后的连续全拼 */
  text: string
  /** 每个音节结束位置（含 0），用于避免跨音节子串误匹配 */
  boundaries: Set<number>
}

/** 生成中文姓名的全拼索引（非汉字原样保留后归一化） */
function buildPinyinIndex(s: string): PinyinIndex {
  const syllables = pinyin(s, { toneType: 'none', type: 'array' })
  let text = ''
  const boundaries = new Set<number>([0])
  for (const syl of syllables) {
    const part = normalizePy(syl)
    if (!part) continue
    text += part
    boundaries.add(text.length)
  }
  return { text, boundaries }
}

// 模块加载时一次性建立拼音索引，避免每次输入重复计算
const moviePinyin = movies.map((m) => normalizePy(m.py))
const guestPinyin = guests.map((g) => buildPinyinIndex(g.name))
const directorPinyin = directors.map((d) => buildPinyinIndex(d.zh))

function rawRank(text: string | null | undefined, q: string): number | null {
  if (!text || !q) return null
  const h = text.toLowerCase()
  if (h === q) return RANK_EXACT
  if (h.startsWith(q)) return RANK_PREFIX
  if (h.includes(q)) return RANK_SUBSTRING
  return null
}

function pinyinRank(stored: string, qPy: string): number | null {
  if (!stored || !qPy) return null
  if (stored === qPy) return RANK_EXACT
  if (stored.startsWith(qPy)) return RANK_PREFIX
  if (stored.includes(qPy)) return RANK_SUBSTRING
  return null
}

/** 姓名拼音匹配：完全一致/前缀允许截断末音节，子串要求对齐音节边界 */
function namePinyinRank(index: PinyinIndex, qPy: string): number | null {
  const { text, boundaries } = index
  if (!text || !qPy) return null
  if (text === qPy) return RANK_EXACT
  if (text.startsWith(qPy)) return RANK_PREFIX
  let from = 1
  while (from < text.length) {
    const i = text.indexOf(qPy, from)
    if (i < 0) break
    if (boundaries.has(i) && boundaries.has(i + qPy.length)) return RANK_SUBSTRING
    from = i + 1
  }
  return null
}

/**
 * 拉丁文姓名匹配：大小写不敏感，仅匹配整名、前缀或词首，
 * 不做任意子串匹配，避免 bomi 命中 Ljubomir 这类误报。
 */
function latinNameRank(name: string | null | undefined, q: string): number | null {
  if (!name || !q) return null
  const h = name.toLowerCase()
  if (h === q) return RANK_EXACT
  if (h.startsWith(q)) return RANK_PREFIX
  const words = h.split(/[^a-z0-9]+/).filter(Boolean)
  if (words.some((w) => w.startsWith(q))) return RANK_WORD
  const nq = normalizePy(q)
  if (!nq) return null
  const compact = normalizePy(h)
  if (compact === nq) return RANK_EXACT
  if (compact.startsWith(nq)) return RANK_PREFIX
  return null
}

function better(best: number | null, next: number | null): number | null {
  if (next === null) return best
  if (best === null || next < best) return next
  return best
}

function rankMovies(q: string, qPy: string): Scored<Movie>[] {
  const out: Scored<Movie>[] = []
  movies.forEach((m, i) => {
    let score: number | null = null
    score = better(score, rawRank(m.title, q))
    score = better(score, rawRank(m.originalTitle, q))
    score = better(score, pinyinRank(moviePinyin[i], qPy))
    if (score !== null) out.push({ item: m, score })
  })
  return out.sort((a, b) => a.score - b.score || a.item.id.localeCompare(b.item.id))
}

function rankGuests(q: string, qPy: string): Scored<Guest>[] {
  const out: Scored<Guest>[] = []
  guests.forEach((g, i) => {
    let score: number | null = null
    score = better(score, rawRank(g.name, q))
    score = better(score, namePinyinRank(guestPinyin[i], qPy))
    if (score !== null) out.push({ item: g, score })
  })
  return out.sort((a, b) => a.score - b.score || a.item.id.localeCompare(b.item.id))
}

function rankDirectors(q: string, qPy: string): Scored<Director>[] {
  const out: Scored<Director>[] = []
  directors.forEach((d, i) => {
    let score: number | null = null
    if (CJK_RE.test(d.zh)) {
      score = better(score, rawRank(d.zh, q))
      score = better(score, latinNameRank(d.zh, q))
      score = better(score, namePinyinRank(directorPinyin[i], qPy))
    } else {
      score = better(score, latinNameRank(d.zh, q))
    }
    score = better(score, latinNameRank(d.en, q))
    if (score !== null) out.push({ item: d, score })
  })
  return out.sort((a, b) => a.score - b.score || a.item.id.localeCompare(b.item.id))
}

/** 期号归一化：忽略大小写、点号、间隔号、连字符与空白 */
function normalizeEpCode(s: string): string {
  return s.toLowerCase().replace(/[\s.·\-_]/g, '')
}

/** 系列优先级：裸数字查询时长节目优先，其次特别期，再马后炮、耳旁风 */
function seriesPriority(s: Episode['series']): number {
  if (s === 'main') return 0
  if (s === 'sp') return 1
  if (s === 'ma' || s === 'ma-sp' || s === 'ma-x') return 2
  if (s === 'er' || s === 'er-sp' || s === 'er-zt' || s === 'er-x') return 3
  return 4
}

/**
 * 期号/期数匹配评分：越小越靠前，null 表示不匹配。
 * 0 = 归一化期号完全一致（ma146 = MA.146）
 * 1 = 显式系列前缀 + 精确期数（no/ma/er/sp）
 * 2 = 显式系列前缀 + 期号前缀（ma14 → MA.146）
 * 3+ = 裸数字精确匹配期数，长节目优先
 */
function episodeCodeScore(e: Episode, q2: string): number | null {
  const label = normalizeEpCode(epLabel(e))
  if (label === q2) return 0
  const m = /^(no|ma|er|sp)(\d+)$/.exec(q2)
  if (m) {
    const [, prefix, digits] = m
    const num = parseInt(digits, 10)
    const sameSeries =
      (prefix === 'no' && e.series === 'main') ||
      (prefix === 'ma' && e.series === 'ma') ||
      (prefix === 'er' && e.series === 'er') ||
      (prefix === 'sp' && e.series === 'sp')
    if (!sameSeries) return null
    if (prefix === 'sp' ? e.sp === num : e.no === num) return 1
    if (label.startsWith(q2)) return 2
    return null
  }
  if (/^\d+$/.test(q2)) {
    const num = parseInt(q2, 10)
    if (e.no === num || e.sp === num) return 3 + seriesPriority(e.series)
  }
  return null
}

function emptySearchResults(): SearchResults {
  return {
    movies: [],
    guests: [],
    directors: [],
    episodes: [],
    topScores: { movies: Infinity, guests: Infinity, directors: Infinity, episodes: Infinity },
  }
}

export function searchAll(query: string): SearchResults {
  const q = query.trim().toLowerCase()
  if (!q) return emptySearchResults()
  const qPy = normalizePy(q)
  const q2 = normalizeEpCode(q)

  const episodeHits: Scored<Episode>[] = []
  for (const e of episodes) {
    const codeScore = episodeCodeScore(e, q2)
    const titleScore = rawRank(e.title, q)
    if (codeScore === null && titleScore === null) continue
    episodeHits.push({
      item: e,
      score: codeScore ?? RANK_EPISODE_TITLE + (titleScore ?? 0),
    })
  }
  episodeHits.sort(
    (a, b) =>
      a.score - b.score ||
      byDateDesc(a.item, b.item) ||
      a.item.id.localeCompare(b.item.id),
  )

  const movieHits = rankMovies(q, qPy)
  const guestHits = rankGuests(q, qPy)
  const directorHits = rankDirectors(q, qPy)

  return {
    movies: movieHits.map((h) => h.item),
    guests: guestHits.map((h) => h.item),
    directors: directorHits.map((h) => h.item),
    episodes: episodeHits.map((h) => h.item),
    topScores: {
      movies: movieHits[0]?.score ?? Infinity,
      guests: guestHits[0]?.score ?? Infinity,
      directors: directorHits[0]?.score ?? Infinity,
      episodes: episodeHits[0]?.score ?? Infinity,
    },
  }
}
