// 文档滚动窗口化：只挂载视口附近的列表行。
// 导演页 / 电影页都用它；除了 idiomatic 的窗口信息，不接收任何业务对象或 JSX。
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { FocusEvent as ReactFocusEvent, KeyboardEvent as ReactKeyboardEvent, RefObject } from 'react'
import { defaultRangeExtractor, useWindowVirtualizer } from '@tanstack/react-virtual'
import type { Range, Virtualizer } from '@tanstack/react-virtual'

export type ArchiveWindowKey = string | number

export interface ArchiveWindowRow {
  index: number
  /** 稳定 key（来自 getItemKey），用于 React key 与 pin */
  key: ArchiveWindowKey
  /** 相对列表容器顶部的 Y（已减去 scrollMargin） */
  top: number
  size: number
}

export interface ArchiveWindowRect {
  top: number
  size: number
}

export interface ArchiveWindowOptions {
  count: number
  getItemKey: (index: number) => ArchiveWindowKey
  estimateSize: (index: number) => number
  /** 聚焦 / 跳转时保留在视口上方的距离（sticky 头部与字母导航的实测高度） */
  scrollPaddingStart?: number
  overscan?: number
  /** 该项在 Tab 顺序里是否有可聚焦元素（电影页的分区标题没有，Tab 要跳过） */
  isTabbable?: (index: number) => boolean
}

/** 定位到某个 key 时的落点 */
export interface RevealOptions {
  align?: 'start' | 'nearest'
  /** 落位后是否把焦点交过去（鼠标跳转不抢焦点） */
  focus?: boolean
}

/** 一次聚焦最多纠正几次落点 */
const CORRECTION_LIMIT = 3
/** 目标行迟迟不挂载时最多等这么多帧 */
const FRAME_LIMIT = 30

const focusableIn = (node: HTMLElement): HTMLElement | null => {
  if (node.matches('a[href], button, [tabindex]')) return node
  return node.querySelector<HTMLElement>('a[href], button, [tabindex]')
}

/**
 * 列表窗口化（文档滚动）。
 * 返回容器 ref、总高、窗口内的行、测量 ref 和导航 / 焦点相关的动作。
 */
export function useArchiveWindow({
  count,
  getItemKey,
  estimateSize,
  scrollPaddingStart = 0,
  overscan = 6,
  isTabbable,
}: ArchiveWindowOptions) {
  const container = useRef<HTMLElement | null>(null)
  const virtualizerRef = useRef<Virtualizer<Window, HTMLElement> | null>(null)
  /** 容器在文档中的 Y（scrollMargin），首帧未知，用 layout effect 校正后再画 */
  const [scrollMargin, setScrollMargin] = useState(0)
  const scrollMarginRef = useRef(0)
  /** 上次容器宽度，用于判断断点 / 旋转 */
  const widthRef = useRef<number | null>(null)
  /** 额外保留挂载的两项：当前焦点项、待聚焦项 */
  const [pinned, setPinned] = useState<{
    focused: ArchiveWindowKey | null
    pending: ArchiveWindowKey | null
  }>({ focused: null, pending: null })
  const [reveal, setReveal] = useState<null | {
    key: ArchiveWindowKey
    align: 'start' | 'nearest'
    focus: boolean
    /** 发起时的焦点元素：用户先自己移走焦点，就放弃这次交接 */
    origin: Element | null
  }>(null)

  // 只有存在 pin 时才需要 key -> 下标，普通打字不必为全表建 Map
  const pinsActive = pinned.focused != null || pinned.pending != null
  const keyIndex = useMemo(() => {
    if (!pinsActive) return null
    const map = new Map<ArchiveWindowKey, number>()
    for (let i = 0; i < count; i += 1) map.set(getItemKey(i), i)
    return map
  }, [count, getItemKey, pinsActive])

  const rangeExtractor = useCallback(
    (range: Range) => {
      const base = defaultRangeExtractor(range)
      const extra: number[] = []
      for (const key of [pinned.focused, pinned.pending]) {
        if (key == null) continue
        const index = keyIndex?.get(key)
        if (index === undefined || index >= count || base.includes(index)) continue
        extra.push(index)
      }
      if (extra.length === 0) return base
      return base.concat(extra).sort((a, b) => a - b)
    },
    [count, keyIndex, pinned],
  )

  /**
   * 估高采样：一次「保锚点重建」期间估高必须稳定。行重测也会触发重建，如果那时
   * 估值恰好换了一档（刚 resize、宽度失效还没跑到），几百行的差值会一次性把列表
   * 平移几千像素。样本属于本实例、按估高函数隔离，只在宽度失效时 reset()。
   */
  const estimateSampler = useMemo(() => {
    const values = new Map<number, number>()
    return {
      sample: (index: number) => {
        const cached = values.get(index)
        if (cached !== undefined) return cached
        const value = estimateSize(index)
        values.set(index, value)
        return value
      },
      reset: () => values.clear(),
    }
  }, [estimateSize])

  const virtualizer = useWindowVirtualizer<HTMLElement>({
    count,
    getItemKey,
    estimateSize: estimateSampler.sample,
    overscan,
    scrollMargin,
    scrollPaddingStart,
    rangeExtractor,
  })

  useLayoutEffect(() => {
    virtualizerRef.current = virtualizer
  }, [virtualizer])

  /** 宽度失效之后要收尾的锚点：首个可见项的 key 与它当时的视口位置 */
  const anchorFix = useRef<null | { index: number; key: ArchiveWindowKey; top: number; frames: number }>(null)
  const anchorFixCleanup = useRef<(() => void) | null>(null)

  /** 失效期间临时把锚点行 pin 住：库自己可能在同一帧再写一次滚动，行一旦被卸掉就没法按 DOM 复核了 */
  const releaseAnchor = useCallback((key: ArchiveWindowKey) => {
    setPinned((prev) => (prev.pending === key ? { ...prev, pending: null } : prev))
  }, [])

  /** 自己写进去的滚动位置：scroll 事件里用它区分"校正写入"和"用户/导航滚动" */
  const expectedScroll = useRef<number | null>(null)
  /** 最近一次已知的 scrollY（自己写入或已处理过的 scroll 事件），用来忽略重复派发的同一位置 */
  const lastSeenScroll = useRef(0)
  /** 每轮校正只容忍一次"库自己的回写"：它会把我们的校正写回原位，必须放过去才轮得到下一帧纠正 */
  const ignoredRevert = useRef(false)

  const scrollBySelf = useCallback((delta: number) => {
    window.scrollBy(0, delta)
    // 同步读回真实位置（可能被文档边界夹住），同一帧内多次自身滚动就按顺序覆盖
    const now = Math.round(window.scrollY)
    expectedScroll.current = now
    lastSeenScroll.current = now
  }, [])

  const stopAnchorFix = useCallback(() => {
    anchorFix.current = null
    expectedScroll.current = null
    anchorFixCleanup.current?.()
    anchorFixCleanup.current = null
  }, [])

  const cancelAnchorFix = useCallback(() => {
    const fix = anchorFix.current
    stopAnchorFix()
    if (fix) releaseAnchor(fix.key)
  }, [releaseAnchor, stopAnchorFix])

  /**
   * 按 DOM 把锚点行放回原来的视口位置，最多追三帧：
   * 重建后的第一次提交可能还没落到 DOM 上，模型的坐标也可能被刚更新的 scrollMargin
   * 带偏，所以以实际 rect 为准、收敛到 1px 以内为止。
   */
  const runAnchorFix = useCallback(() => {
    /** 一帧一步：等提交落地 → 按 DOM 把锚点行拉回来 → 不够再等下一帧 */
    const step = () => {
      const fix = anchorFix.current
      if (!fix) return
      // 等这次失效的提交真正落到 DOM：容器还停在旧位置时读 rect 会把刚补的滚动又抵回去
      const containerNode = container.current
      const containerY = containerNode
        ? Math.round(containerNode.getBoundingClientRect().top + window.scrollY)
        : scrollMarginRef.current
      if (Math.abs(containerY - scrollMarginRef.current) > 1) {
        fix.frames += 1
        if (fix.frames < 6) {
          window.requestAnimationFrame(step)
          return
        }
      }
      const el = containerNode?.querySelector<HTMLElement>(`[data-index="${fix.index}"]`)
      if (!el || !el.isConnected || getItemKey(fix.index) !== fix.key) {
        stopAnchorFix()
        releaseAnchor(fix.key)
        return
      }
      const delta = el.getBoundingClientRect().top - fix.top
      // 上限按整篇文档高度算：断点切换会合法地移动数千像素，视口倍数的阈值会误丢这种校正
      if (Math.abs(delta) > 1 && Math.abs(delta) < document.documentElement.scrollHeight) {
        scrollBySelf(delta)
      }
      fix.frames += 1
      if (fix.frames < 6 && Math.abs(delta) > 1) {
        window.requestAnimationFrame(step)
        return
      }
      stopAnchorFix()
      releaseAnchor(fix.key)
    }
    step()
  }, [getItemKey, releaseAnchor, scrollBySelf, stopAnchorFix])

  /**
   * 宽度变了：整表失效（清缓存 + 递增测量版本 + 重置重建起点），再立刻重测挂载的行，
   * 否则离屏旧高度会留在偏移和总高里。
   *
   * 失效会让离屏行从实测高度退回 estimate，深滚时前序差值累积成数千像素，所以整个
   * 过程围绕"首个可见项"做保锚点：DOM 取锚点 → 按模型先补一次位移 → 之后三帧内按
   * DOM 复核，直到它回到原来的视口位置。只在宽度变化这条路径调用，用户一滚动就放弃。
   */
  const refreshMeasuredSizes = useCallback(() => {
    const v = virtualizerRef.current
    if (!v) return
    const scrollBefore = window.scrollY

    // 用 DOM 选锚点：模型的坐标可能被刚更新的 scrollMargin 带偏，rect 才是用户看到的
    let anchorIndex = -1
    let anchorTop = 0
    const containerNode = container.current
    if (containerNode) {
      for (const el of Array.from(containerNode.querySelectorAll<HTMLElement>('[data-index]'))) {
        const rect = el.getBoundingClientRect()
        if (rect.bottom <= scrollPaddingStart) continue
        const index = Number(el.dataset.index)
        if (anchorIndex < 0 || index < anchorIndex) {
          anchorIndex = index
          // 目标就是它此刻的视口位置：容器随页头/留白整体上下移动属于页面重排，
          // 这里只管列表内部别再自己挪（模型位移由下面的 correction 补）。
          anchorTop = rect.top
        }
      }
    }
    if (anchorIndex < 0) {
      const item = v.getVirtualItemForOffset((v.scrollOffset ?? scrollBefore) + scrollPaddingStart)
      if (!item) return
      anchorIndex = item.index
      anchorTop = item.start - scrollBefore
    }
    const anchorKey = getItemKey(anchorIndex)
    const anchorStart = v.measurementsCache[anchorIndex]?.start ?? 0

    // 先把锚点行钉住，失效后的重建不一定还包含它
    setPinned((prev) => (prev.pending === anchorKey ? prev : { ...prev, pending: anchorKey }))

    estimateSampler.reset()
    const mounted = Array.from(v.elementsCache.values())
    v.measure()
    for (const node of mounted) if (node.isConnected) v.measureElement(node)
    void v.getVirtualItems() // 触发这次失效后的重建，下面读到的才是新位置

    if (getItemKey(anchorIndex) !== anchorKey) return // 列表已经换了，不猜
    const after = v.measurementsCache[anchorIndex]
    if (after) {
      // 库自己对挂载行做的滚动补偿已经写进 scrollY，这里只补模型位移的残差
      const correction = after.start - anchorStart - (window.scrollY - scrollBefore)
      if (Number.isFinite(correction) && Math.abs(correction) <= document.documentElement.scrollHeight) {
        // 首轮也必须记进 expectedScroll，否则它的 scroll 事件会被当成"没有待确认的自身写入"
        if (Math.abs(correction) >= 1) scrollBySelf(correction)
      }
    }

    // 之后三帧内按实际 DOM 复核（用户的滚动/按键会取消这次收尾）
    ignoredRevert.current = false
    anchorFix.current = { index: anchorIndex, key: anchorKey, top: anchorTop, frames: 0 }
    if (!anchorFixCleanup.current) {
      const onUser = () => cancelAnchorFix()
      // 原生滚动条拖拽只会产生 scroll 事件：和自身校正的期望值比对，差超过 1px 就算外部滚动
      const onScroll = () => {
        const fix = anchorFix.current
        if (!fix) return
        const now = Math.round(window.scrollY)
        if (now === lastSeenScroll.current) return // 同一位置被重复派发，忽略
        const expected = expectedScroll.current
        expectedScroll.current = null
        lastSeenScroll.current = now
        if (expected !== null && Math.abs(now - expected) <= 1) return // 自己写入的那次
        // 位置在没记账的情况下变了。虚拟器会在我们写完后再把位置写回去一次，那一笔要放过去，
        // 否则这一轮校正永远收敛不了；之后再出现未记账的变化就是用户/页面的滚动，立即取消，
        // 绝不再把视口拉回旧锚点。
        if (!ignoredRevert.current) {
          ignoredRevert.current = true
          return
        }
        cancelAnchorFix()
      }
      window.addEventListener('wheel', onUser, { capture: true, passive: true })
      window.addEventListener('touchmove', onUser, { capture: true, passive: true })
      window.addEventListener('keydown', onUser, true)
      window.addEventListener('scroll', onScroll, { passive: true })
      anchorFixCleanup.current = () => {
        expectedScroll.current = null
        window.removeEventListener('wheel', onUser, { capture: true } as EventListenerOptions)
        window.removeEventListener('touchmove', onUser, { capture: true } as EventListenerOptions)
        window.removeEventListener('keydown', onUser, true)
        window.removeEventListener('scroll', onScroll)
      }
    }
    window.requestAnimationFrame(runAnchorFix)
  }, [cancelAnchorFix, estimateSampler, getItemKey, runAnchorFix, scrollBySelf, scrollPaddingStart])

  /** 重新校准列表在文档中的位置（上方内容变高、导航换行） */
  const sync = useCallback(() => {
    const node = container.current
    if (!node) return
    const rect = node.getBoundingClientRect()
    const next = Math.round(rect.top + window.scrollY)
    if (next !== scrollMarginRef.current) {
      scrollMarginRef.current = next
      setScrollMargin(next)
    }
    const width = Math.round(rect.width)
    if (width > 0) {
      if (widthRef.current !== null && width !== widthRef.current) refreshMeasuredSizes()
      widthRef.current = width
    }
  }, [refreshMeasuredSizes])

  /** 把所有新挂载行的实测推迟到一个微任务里，避免逐行触发强制重排 */
  const measureQueue = useRef<HTMLElement[]>([])
  const measureScheduled = useRef(false)
  const measureRef = useCallback((node: HTMLElement | null) => {
    const v = virtualizerRef.current
    if (!v) return
    if (!node) {
      v.measureElement(null)
      return
    }
    measureQueue.current.push(node)
    if (measureScheduled.current) return
    measureScheduled.current = true
    queueMicrotask(() => {
      measureScheduled.current = false
      const nodes = measureQueue.current
      measureQueue.current = []
      for (const item of nodes) if (item.isConnected) v.measureElement(item)
    })
  }, [])

  const containerRef = useCallback(
    (node: HTMLElement | null) => {
      container.current = node
      // 不在这里清 widthRef：回调身份随渲染变化会让同一个 <ul> 重新挂载，
      // 抹掉宽度基线就等于把这次 resize 的失效机会丢掉（估高换了档、高度却没人重算）。
      if (node) sync()
    },
    [sync],
  )

  useEffect(() => cancelAnchorFix, [cancelAnchorFix])

  useEffect(() => {
    sync()
    const observer = new ResizeObserver(() => sync())
    observer.observe(document.body)
    window.addEventListener('resize', sync)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', sync)
    }
  }, [sync])

  const scrollToIndex = useCallback(
    (index: number, align: 'start' | 'center' | 'end' | 'auto' = 'auto') => {
      virtualizer.scrollToIndex(index, { align, behavior: 'auto' })
    },
    [virtualizer],
  )

  const pinFocusedKey = useCallback((key: ArchiveWindowKey | null) => {
    setPinned((prev) => (prev.focused === key ? prev : { ...prev, focused: key }))
  }, [])

  /** 滚动到某个 key（可选交还焦点）。滚动落点按实测值再纠正一次，避免估算误差造成的二次跳动。 */
  const revealKey = useCallback(
    (key: ArchiveWindowKey, { align = 'nearest', focus = true }: RevealOptions = {}) => {
      setPinned((prev) => (prev.pending === key ? prev : { ...prev, pending: key }))
      setReveal({ key, align, focus, origin: focus ? document.activeElement : null })
    },
    [],
  )

  useEffect(() => {
    if (!reveal) return
    const index = keyIndex?.get(reveal.key)
    let cancelled = false
    let frame = 0
    let corrections = 0

    const settle = () => {
      setReveal(null)
      setPinned((prev) => (prev.pending === reveal.key ? { ...prev, pending: null } : prev))
    }

    const step = () => {
      if (cancelled) return
      // 用户已经自己把焦点移走（Tab 去下一个字母、点回搜索框）：不再抢回，也不再纠正落点
      if (reveal.focus && reveal.origin !== null && document.activeElement !== reveal.origin) {
        settle()
        return
      }
      const node =
        index === undefined
          ? null
          : container.current?.querySelector<HTMLElement>(`[data-index="${index}"]`)
      if (node) {
        const rect = node.getBoundingClientRect()
        // 行本身高于 sticky 之下的可用高度时，顶对齐和底对齐会互相打架，固定按顶对齐
        const tallerThanView = rect.height > window.innerHeight - scrollPaddingStart
        const delta =
          reveal.align === 'start' || tallerThanView
            ? rect.top - scrollPaddingStart
            : rect.top < scrollPaddingStart
              ? rect.top - scrollPaddingStart
              : rect.bottom > window.innerHeight
                ? rect.bottom - window.innerHeight
                : 0
        if (Math.abs(delta) > 1 && corrections < CORRECTION_LIMIT) {
          corrections += 1
          window.scrollBy(0, delta)
          frame += 1
          window.requestAnimationFrame(step)
          return
        }
        if (reveal.focus) {
          const target = focusableIn(node)
          if (target) target.focus({ preventScroll: true })
        }
        settle()
        return
      }
      if (index === undefined || frame >= FRAME_LIMIT) {
        settle()
        return
      }
      frame += 1
      window.requestAnimationFrame(step)
    }

    window.requestAnimationFrame(step)
    return () => {
      cancelled = true
    }
  }, [keyIndex, reveal, scrollPaddingStart])

  /** Tab 只在「目标未挂载 / 被 sticky 遮住」时接管一次，首尾不设陷阱 */
  const onKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLElement>) => {
      if (event.key !== 'Tab' || event.altKey || event.ctrlKey || event.metaKey) return
      const row = (event.target as HTMLElement).closest<HTMLElement>('[data-index]')
      if (!row || !container.current?.contains(row)) return
      const index = Number(row.getAttribute('data-index'))
      if (!Number.isInteger(index)) return
      const step = event.shiftKey ? -1 : 1
      // 跳过不在 Tab 顺序里的项（分区标题）
      let next = index + step
      while (next >= 0 && next < count && isTabbable && !isTabbable(next)) next += step
      if (next < 0 || next >= count) return // 首尾交给浏览器
      const target = container.current.querySelector<HTMLElement>(`[data-index="${next}"]`)
      if (target) {
        const rect = target.getBoundingClientRect()
        if (rect.top >= scrollPaddingStart && rect.bottom <= window.innerHeight) return // 已可见，放行
      }
      event.preventDefault()
      scrollToIndex(next, 'auto')
      revealKey(getItemKey(next), { align: 'nearest' })
    },
    [count, getItemKey, isTabbable, revealKey, scrollPaddingStart, scrollToIndex],
  )

  const onFocus = useCallback(
    (event: ReactFocusEvent<HTMLElement>) => {
      const row = (event.target as HTMLElement).closest<HTMLElement>('[data-index]')
      if (!row || !container.current?.contains(row)) return
      const index = Number(row.getAttribute('data-index'))
      if (!Number.isInteger(index) || index >= count) return
      pinFocusedKey(getItemKey(index))
    },
    [count, getItemKey, pinFocusedKey],
  )

  const onBlur = useCallback(
    (event: ReactFocusEvent<HTMLElement>) => {
      const next = event.relatedTarget as Node | null
      if (next && event.currentTarget.contains(next)) return
      pinFocusedKey(null)
    },
    [pinFocusedKey],
  )

  const rows: ArchiveWindowRow[] = virtualizer.getVirtualItems().map((item) => ({
    index: item.index,
    key: item.key as ArchiveWindowKey,
    top: item.start - scrollMargin,
    size: item.size,
  }))

  const getLayout = useCallback(
    (index: number): ArchiveWindowRect => {
      const item = virtualizer.measurementsCache[index]
      if (item) return { top: item.start - scrollMargin, size: item.size }
      return { top: 0, size: estimateSize(index) }
    },
    [estimateSize, scrollMargin, virtualizer],
  )

  const getContainer = useCallback(() => container.current, [])

  return {
    containerRef,
    containerProps: { ref: containerRef, style: { position: 'relative' as const, height: virtualizer.getTotalSize() } },
    getContainer,
    totalSize: virtualizer.getTotalSize(),
    rows,
    getLayout,
    measureRef,
    scrollToIndex,
    revealKey,
    pinFocusedKey,
    listHandlers: { onKeyDown, onFocus, onBlur },
    sync,
  }
}

/**
 * sticky 头部（以及可选的字母导航）在视口顶部占住的实测高度。
 * 用 computed top + 实测高度，避免和 CSS scroll-margin 叠加。
 */
export function useStickyOffset(nav?: RefObject<HTMLElement | null>): number {
  const [offset, setOffset] = useState(0)

  useEffect(() => {
    const header = document.querySelector('header')
    const navNode = nav ? nav.current : null
    const measure = () => {
      let next = 0
      if (header) next = Math.max(next, header.getBoundingClientRect().height)
      if (navNode) {
        const top = Number.parseFloat(getComputedStyle(navNode).top)
        next = Math.max(next, (Number.isFinite(top) ? top : 0) + navNode.getBoundingClientRect().height)
      }
      const rounded = Math.round(next)
      setOffset((prev) => (prev === rounded ? prev : rounded))
    }
    measure()
    const observer = new ResizeObserver(measure)
    if (header) observer.observe(header)
    if (navNode) observer.observe(navNode)
    window.addEventListener('resize', measure)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [nav])

  return offset
}

/**
 * 结果变短后，只有当前滚动位置已经越过新内容底部（结果末端跑到了可视区上沿之上）
 * 才把视口带回结果起点；结果起点落在视口下方（短视口 + 多行字母导航）不算越界，
 * 否则会把正在编辑的输入框顶到 sticky 页头下面。不移动焦点。
 */
export function revealResultStart(node: HTMLElement | null, padding: number) {
  if (!node) return
  const rect = node.getBoundingClientRect()
  if (rect.bottom > padding + 1) return
  window.scrollTo(0, Math.max(Math.round(rect.top + window.scrollY - padding), 0))
}
