'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

import {
  deleteSkipConfig,
  EpisodeSkipConfig,
  getSkipConfig,
  saveSkipConfig,
  SkipSegment,
} from '@/lib/db.client';

interface SkipControllerProps {
  source: string;
  id: string;
  title: string;
  episodeIndex?: number; // 新增：当前集数索引，用于区分不同集数
  artPlayerRef: React.MutableRefObject<any>;
  currentTime?: number;
  duration?: number;
  isSettingMode?: boolean;
  onSettingModeChange?: (isOpen: boolean) => void;
  onNextEpisode?: () => void; // 新增：跳转下一集的回调
  showSettingsPanel?: boolean;
}

export default function SkipController({
  source,
  id,
  title,
  episodeIndex = 0,
  artPlayerRef,
  currentTime = 0,
  duration = 0,
  isSettingMode = false,
  onSettingModeChange,
  onNextEpisode,
  showSettingsPanel = false,
}: SkipControllerProps) {
  const [skipConfig, setSkipConfig] = useState<EpisodeSkipConfig | null>(null);
  const [showSkipButton, setShowSkipButton] = useState(false);
  const [currentSkipSegment, setCurrentSkipSegment] =
    useState<SkipSegment | null>(null);
  const [newSegment, setNewSegment] = useState<Partial<SkipSegment>>({});

  // 自动跳过和自动下一集状态
  const [autoSkipEnabled, setAutoSkipEnabled] = useState(() => {
    if (typeof window !== 'undefined') {
      const saved = localStorage.getItem('enableAutoSkip');
      return saved !== null ? JSON.parse(saved) : true;
    }
    return true;
  });

  const [autoNextEpisodeEnabled, setAutoNextEpisodeEnabled] = useState(() => {
    if (typeof window !== 'undefined') {
      const saved = localStorage.getItem('enableAutoNextEpisode');
      return saved !== null ? JSON.parse(saved) : true;
    }
    return true;
  });

  // 批量设置模式
  const [batchSettings, setBatchSettings] = useState({
    openingStart: '0:00',
    openingEnd: '1:30',
    endingMode: 'remaining',
    endingStart: '2:00',
    endingEnd: '',
    autoSkip: autoSkipEnabled,
    autoNextEpisode: autoNextEpisodeEnabled,
  });

  const lastSkipTimeRef = useRef<number>(0);
  const skipTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const autoSkipTimeoutRef = useRef<NodeJS.Timeout | null>(null);

  // 🔥 关键修复：记录已处理的片段，防止重复触发
  const lastProcessedSegmentRef = useRef<{
    type: string;
    episodeId: string;
  } | null>(null);

  // 🔥 新增：防止集数切换后立即触发的冷却时间
  const episodeSwitchCooldownRef = useRef<number>(0);

  // 🔑 使用 ref 来存储 batchSettings，避免触发不必要的重新渲染
  const batchSettingsRef = useRef(batchSettings);

  // 🔑 同步 batchSettings 到 ref
  useEffect(() => {
    batchSettingsRef.current = batchSettings;
  }, [batchSettings]);

  // 时间格式转换函数
  const timeToSeconds = useCallback((timeStr: string): number => {
    if (!timeStr || timeStr.trim() === '') return 0;

    // 支持多种格式: "2:10", "2:10.5", "130", "130.5"
    if (timeStr.includes(':')) {
      const parts = timeStr.split(':');
      const minutes = parseInt(parts[0]) || 0;
      const seconds = parseFloat(parts[1]) || 0;
      return minutes * 60 + seconds;
    } else {
      return parseFloat(timeStr) || 0;
    }
  }, []);

  const formatTime = useCallback((seconds: number): string => {
    const mins = Math.floor(seconds / 60);
    const secs = Math.floor(seconds % 60);
    return `${mins}:${secs.toString().padStart(2, '0')}`;
  }, []);

  // 加载跳过配置
  const loadSkipConfig = useCallback(async () => {
    try {
      const config = await getSkipConfig(source, id);
      setSkipConfig(config);
    } catch (err) {
      console.error('❌ 加载跳过配置失败:', err);
    }
  }, [source, id]);

  // 自动跳过逻辑
  const handleAutoSkip = useCallback(
    (segment: SkipSegment) => {
      if (!artPlayerRef.current) return;

      // 如果是片尾且开启了自动下一集，直接跳转下一集
      if (
        segment.type === 'ending' &&
        segment.autoNextEpisode &&
        onNextEpisode
      ) {
        // 🔑 先暂停视频，防止 video:ended 事件再次触发
        if (artPlayerRef.current) {
          if (!artPlayerRef.current.paused) {
            artPlayerRef.current.pause();
          }
          // 显示跳过提示
          if (artPlayerRef.current.notice) {
            artPlayerRef.current.notice.show = '自动跳转下一集';
          }
        }
        // 🔥 设置冷却时间，防止新集数立即触发
        episodeSwitchCooldownRef.current = Date.now();
        console.log(
          `🚫 [SkipController] 设置集数切换冷却时间: ${episodeSwitchCooldownRef.current}`
        );

        // 🔥 关键修复：立即调用 onNextEpisode，不使用延迟
        onNextEpisode();
      } else {
        // 否则跳到片段结束位置
        const targetTime = segment.end + 1;
        artPlayerRef.current.currentTime = targetTime;
        lastSkipTimeRef.current = Date.now();

        // 显示跳过提示
        if (artPlayerRef.current.notice) {
          const segmentName = segment.type === 'opening' ? '片头' : '片尾';
          artPlayerRef.current.notice.show = `自动跳过${segmentName}`;
        }
      }

      setCurrentSkipSegment(null);
    },
    [artPlayerRef, onNextEpisode]
  );

  // 检查当前播放时间是否在跳过区间内
  const checkSkipSegment = useCallback(
    (time: number) => {
      // 🔥 检查冷却时间：如果刚切换集数不到3秒，不处理任何跳过逻辑
      const cooldownTime = 3000; // 3秒冷却时间
      const timeSinceSwitch = Date.now() - episodeSwitchCooldownRef.current;
      if (
        episodeSwitchCooldownRef.current > 0 &&
        timeSinceSwitch < cooldownTime
      ) {
        // console.log(`⏳ [SkipController] 冷却中，已过${timeSinceSwitch}ms，还需${cooldownTime - timeSinceSwitch}ms`);
        return;
      }

      // 🔑 使用 ref 中的 batchSettings，避免闭包问题
      const currentBatchSettings = batchSettingsRef.current;

      console.log(
        `🔍 [SkipController] 检查时间点 ${time.toFixed(2)}s, autoSkip=${
          currentBatchSettings.autoSkip
        }, autoNextEpisode=${currentBatchSettings.autoNextEpisode}`
      );

      // 如果没有保存的配置，使用 batchSettings 默认配置
      let segments = skipConfig?.segments;

      if (!segments || segments.length === 0) {
        // 根据 batchSettings 生成临时配置
        const tempSegments: SkipSegment[] = [];

        // 添加片头配置
        const openingStart = timeToSeconds(currentBatchSettings.openingStart);
        const openingEnd = timeToSeconds(currentBatchSettings.openingEnd);
        if (openingStart < openingEnd) {
          tempSegments.push({
            type: 'opening',
            start: openingStart,
            end: openingEnd,
            autoSkip: currentBatchSettings.autoSkip,
          });
          console.log(
            `✅ [SkipController] 添加片头配置: ${openingStart}s-${openingEnd}s, autoSkip=${currentBatchSettings.autoSkip}`
          );
        }

        // 添加片尾配置（如果设置了）
        if (duration > 0 && currentBatchSettings.endingStart) {
          const endingStartSeconds = timeToSeconds(
            currentBatchSettings.endingStart
          );
          const endingStart =
            currentBatchSettings.endingMode === 'remaining'
              ? duration - endingStartSeconds
              : endingStartSeconds;

          tempSegments.push({
            type: 'ending',
            start: endingStart,
            end: duration,
            autoSkip: currentBatchSettings.autoSkip,
            autoNextEpisode: currentBatchSettings.autoNextEpisode,
            mode: currentBatchSettings.endingMode as 'absolute' | 'remaining',
            remainingTime:
              currentBatchSettings.endingMode === 'remaining'
                ? endingStartSeconds
                : undefined,
          });
          console.log(
            `✅ [SkipController] 添加片尾配置: ${endingStart}s-${duration}s, autoSkip=${currentBatchSettings.autoSkip}, autoNextEpisode=${currentBatchSettings.autoNextEpisode}`
          );
        }

        segments = tempSegments;
        console.log(
          `📋 [SkipController] 使用临时配置，共${tempSegments.length}个片段`
        );
      } else {
        // 如果有保存的配置，处理 remaining 模式
        segments = segments.map((seg) => {
          if (
            seg.type === 'ending' &&
            seg.mode === 'remaining' &&
            seg.remainingTime
          ) {
            // 重新计算 start 和 end（基于当前视频的 duration）
            return {
              ...seg,
              start: duration - seg.remainingTime,
              end: duration,
            };
          }
          return seg;
        });
      }

      if (!segments || segments.length === 0) {
        return;
      }

      const currentSegment = segments.find(
        (segment) => time >= segment.start && time <= segment.end
      );

      console.log(
        `🔎 [SkipController] 查找片段结果: currentSegment=${
          currentSegment
            ? `${currentSegment.type}(${currentSegment.start}s-${currentSegment.end}s)`
            : 'null'
        }, currentSkipSegment=${currentSkipSegment?.type || 'null'}`
      );

      // 🔥 关键修复：使用 source + id + episodeIndex 作为集数标识，确保不同集数有不同的ID
      const currentEpisodeId = `${source}_${id}_${episodeIndex}`;
      const lastProcessed = lastProcessedSegmentRef.current;

      // 比较片段类型而不是对象引用（避免临时对象导致的重复触发）
      if (currentSegment && currentSegment.type !== currentSkipSegment?.type) {
        console.log(
          `🎯 [SkipController] 检测到${currentSegment.type}片段: ${currentSegment.start}s-${currentSegment.end}s, autoSkip=${currentSegment.autoSkip}`
        );
        console.log(
          `📌 [SkipController] 防重复检查: lastProcessed=${
            lastProcessed
              ? `${lastProcessed.type}@${lastProcessed.episodeId}`
              : 'null'
          }, currentEpisodeId=${currentEpisodeId}`
        );

        // 🔥 关键修复：检查是否已经处理过这个片段（同一集同一片段类型）
        if (
          lastProcessed &&
          lastProcessed.type === currentSegment.type &&
          lastProcessed.episodeId === currentEpisodeId
        ) {
          console.log(
            `⚠️ [防重复] 已处理过 ${currentSegment.type} 片段，跳过重复触发`
          );
          return;
        }

        setCurrentSkipSegment(currentSegment);

        // 检查当前片段是否开启自动跳过（默认为true）
        const shouldAutoSkip = currentSegment.autoSkip !== false;
        console.log(
          `🔧 [SkipController] shouldAutoSkip=${shouldAutoSkip}, currentSegment.autoSkip=${currentSegment.autoSkip}`
        );

        if (shouldAutoSkip) {
          // 🔥 标记已处理
          lastProcessedSegmentRef.current = {
            type: currentSegment.type,
            episodeId: currentEpisodeId,
          };
          console.log(
            `🚀 [SkipController] 执行自动跳过: ${currentSegment.type}`
          );

          // 🔥 关键修复：立即执行跳过，不延迟！
          handleAutoSkip(currentSegment);
          setShowSkipButton(false); // 自动跳过时不显示按钮
        } else {
          console.log(`👆 [SkipController] 显示手动跳过按钮`);
          // 手动模式：显示跳过按钮
          setShowSkipButton(true);

          // 自动隐藏跳过按钮
          if (skipTimeoutRef.current) {
            clearTimeout(skipTimeoutRef.current);
          }
          skipTimeoutRef.current = setTimeout(() => {
            setShowSkipButton(false);
            setCurrentSkipSegment(null);
          }, 8000);
        }
      } else if (!currentSegment && currentSkipSegment?.type) {
        setCurrentSkipSegment(null);
        setShowSkipButton(false);
        if (skipTimeoutRef.current) {
          clearTimeout(skipTimeoutRef.current);
        }
        if (autoSkipTimeoutRef.current) {
          clearTimeout(autoSkipTimeoutRef.current);
        }
      }
    },
    [
      skipConfig,
      currentSkipSegment,
      handleAutoSkip,
      duration,
      timeToSeconds,
      source,
      id,
      episodeIndex,
    ] // 🔥 添加 episodeIndex 依赖，用于防重复检查
  );

  // 执行跳过
  const handleSkip = useCallback(() => {
    if (!currentSkipSegment || !artPlayerRef.current) return;

    // 如果是片尾且有下一集回调，则播放下一集
    if (currentSkipSegment.type === 'ending' && onNextEpisode) {
      setShowSkipButton(false);
      setCurrentSkipSegment(null);

      if (skipTimeoutRef.current) {
        clearTimeout(skipTimeoutRef.current);
      }

      // 🔑 先暂停视频并显示提示，防止 video:ended 事件再次触发
      if (artPlayerRef.current) {
        if (!artPlayerRef.current.paused) {
          artPlayerRef.current.pause();
        }
        // 显示提示
        if (artPlayerRef.current.notice) {
          artPlayerRef.current.notice.show = '正在播放下一集...';
        }
      }

      // 🔥 关键修复：立即调用 onNextEpisode，不使用延迟
      // onNextEpisode 内部会设置 isSkipControllerTriggeredRef 标志，必须在 video:ended 事件之前设置
      onNextEpisode();
      return;
    }

    // 片头或没有下一集回调时，执行普通跳过
    const targetTime = currentSkipSegment.end + 1; // 跳到片段结束后1秒
    artPlayerRef.current.currentTime = targetTime;
    lastSkipTimeRef.current = Date.now();

    setShowSkipButton(false);
    setCurrentSkipSegment(null);

    if (skipTimeoutRef.current) {
      clearTimeout(skipTimeoutRef.current);
    }

    // 显示跳过提示
    if (artPlayerRef.current.notice) {
      const segmentName =
        currentSkipSegment.type === 'opening' ? '片头' : '片尾';
      artPlayerRef.current.notice.show = `已跳过${segmentName}`;
    }
  }, [currentSkipSegment, artPlayerRef, onNextEpisode]);

  // 初始化加载配置
  useEffect(() => {
    loadSkipConfig();
  }, [loadSkipConfig]);

  // 监听 localStorage 变化，同步自动跳过和自动下一集状态
  useEffect(() => {
    const handleStorageChange = (e: StorageEvent) => {
      if (e.key === 'enableAutoSkip' && e.newValue !== null) {
        setAutoSkipEnabled(JSON.parse(e.newValue));
      }
      if (e.key === 'enableAutoNextEpisode' && e.newValue !== null) {
        setAutoNextEpisodeEnabled(JSON.parse(e.newValue));
      }
    };

    const handleCustomEvent = (e: CustomEvent) => {
      if (e.detail.key === 'enableAutoSkip') {
        setAutoSkipEnabled(e.detail.value);
      }
      if (e.detail.key === 'enableAutoNextEpisode') {
        setAutoNextEpisodeEnabled(e.detail.value);
      }
    };

    window.addEventListener('storage', handleStorageChange);
    window.addEventListener(
      'localStorageChanged',
      handleCustomEvent as EventListener
    );

    return () => {
      window.removeEventListener('storage', handleStorageChange);
      window.removeEventListener(
        'localStorageChanged',
        handleCustomEvent as EventListener
      );
    };
  }, []);

  // 当 skipConfig 改变时，同步到 batchSettings
  useEffect(() => {
    if (skipConfig && skipConfig.segments && skipConfig.segments.length > 0) {
      // 找到片头和片尾片段
      const openingSegment = skipConfig.segments.find(
        (s) => s.type === 'opening'
      );
      const endingSegment = skipConfig.segments.find(
        (s) => s.type === 'ending'
      );

      setBatchSettings((prev) => ({
        ...prev,
        openingStart: openingSegment
          ? formatTime(openingSegment.start)
          : prev.openingStart,
        openingEnd: openingSegment
          ? formatTime(openingSegment.end)
          : prev.openingEnd,
        endingStart: endingSegment
          ? endingSegment.mode === 'remaining' && endingSegment.remainingTime
            ? formatTime(endingSegment.remainingTime)
            : duration > 0
            ? formatTime(duration - endingSegment.start)
            : prev.endingStart
          : prev.endingStart,
        endingEnd: endingSegment
          ? endingSegment.mode === 'remaining' &&
            endingSegment.end < duration &&
            duration > 0
            ? formatTime(duration - endingSegment.end)
            : ''
          : prev.endingEnd,
        endingMode:
          endingSegment?.mode === 'absolute' ? 'absolute' : 'remaining',
      }));
    }
  }, [skipConfig, duration, formatTime]);

  // 关闭弹窗的统一处理函数
  const handleCloseDialog = useCallback(() => {
    onSettingModeChange?.(false);
    setBatchSettings({
      openingStart: '0:00',
      openingEnd: '1:30',
      endingMode: 'remaining',
      endingStart: '2:00',
      endingEnd: '',
      autoSkip: autoSkipEnabled,
      autoNextEpisode: autoNextEpisodeEnabled,
    });
  }, [onSettingModeChange, autoSkipEnabled, autoNextEpisodeEnabled]);

  // 监听播放时间变化
  useEffect(() => {
    if (currentTime > 0) {
      checkSkipSegment(currentTime);
    }
  }, [currentTime, checkSkipSegment]);

  // 当 source 或 id 或 episodeIndex 变化时，清理所有状态（换集时）
  useEffect(() => {
    console.log(
      `🔄 [SkipController] 集数变化: source=${source}, id=${id}, episodeIndex=${episodeIndex}, 清理状态`
    );
    console.log(
      `🧹 [SkipController] 清理前 lastProcessedSegmentRef:`,
      lastProcessedSegmentRef.current
    );
    setShowSkipButton(false);
    setCurrentSkipSegment(null);
    // 🔥 清除已处理标记，允许新集数重新处理
    lastProcessedSegmentRef.current = null;
    // 🔥 设置冷却时间，防止新集数立即触发自动跳过
    episodeSwitchCooldownRef.current = Date.now();
    console.log(
      `✅ [SkipController] 已清除 lastProcessedSegmentRef，设置冷却时间，允许新集数处理`
    );

    if (skipTimeoutRef.current) {
      clearTimeout(skipTimeoutRef.current);
    }
    if (autoSkipTimeoutRef.current) {
      clearTimeout(autoSkipTimeoutRef.current);
    }
  }, [source, id, episodeIndex]);

  // 组件卸载时清理定时器
  useEffect(() => {
    return () => {
      if (skipTimeoutRef.current) {
        clearTimeout(skipTimeoutRef.current);
      }
      if (autoSkipTimeoutRef.current) {
        clearTimeout(autoSkipTimeoutRef.current);
      }
    };
  }, []);

  // 监听 ESC 键和点击外部关闭弹窗
  useEffect(() => {
    if (!isSettingMode) return;

    const handleEscKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        handleCloseDialog();
      }
    };

    const handleClickOutside = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      // 检查点击是否在面板外部（包括背景遮罩）
      if (!target.closest('.skip-settings-panel')) {
        handleCloseDialog();
      }
    };

    // 延迟添加点击监听器，避免打开时立即触发
    const timeoutId = setTimeout(() => {
      window.addEventListener('keydown', handleEscKey);
      window.addEventListener('click', handleClickOutside);
    }, 100);

    return () => {
      clearTimeout(timeoutId);
      window.removeEventListener('keydown', handleEscKey);
      window.removeEventListener('click', handleClickOutside);
    };
  }, [isSettingMode, handleCloseDialog]);

  return (
    <div className='skip-controller'>
      {/* 跳过按钮 - 放在播放器内左上角 */}
      {showSkipButton && currentSkipSegment && (
        <div className='absolute top-4 left-4 z-30 bg-black/80 text-white px-4 py-2 rounded-lg backdrop-blur-sm border border-white/20 shadow-lg animate-fade-in'>
          <div className='flex items-center space-x-3'>
            <span className='text-sm'>
              {currentSkipSegment.type === 'opening'
                ? '检测到片头'
                : '检测到片尾'}
            </span>
            <button
              onClick={handleSkip}
              className='px-3 py-1 bg-green-600 hover:bg-green-700 rounded text-sm font-medium transition-colors'
            >
              {currentSkipSegment.type === 'ending' && onNextEpisode
                ? '下一集 ▶'
                : '跳过'}
            </button>
          </div>
        </div>
      )}

      {/* 设置模式面板 - 播放器中间上方 */}
      {isSettingMode && (
        <div className='fixed inset-0 z-[99999] pointer-events-auto bg-black/50 backdrop-blur-sm'>
          <div className='absolute top-1/2 left-1/2 transform -translate-x-1/2 -translate-y-1/2 pointer-events-auto'>
            <div className='skip-settings-panel glass-card-dark backdrop-blur-xl rounded-xl p-4 w-80 max-h-[60vh] overflow-y-auto border border-gray-600/40 shadow-2xl'>
              <div className='flex justify-between items-center mb-3 pb-2 border-b border-gray-600/40'>
                <h3 className='text-sm font-semibold text-gray-100'>
                  智能跳过
                </h3>
                <button
                  onClick={() => onSettingModeChange?.(false)}
                  className='text-gray-400 hover:text-gray-200 p-1 rounded hover:bg-gray-700 transition-colors'
                  title='关闭'
                >
                  <svg
                    className='w-3 h-3'
                    fill='none'
                    stroke='currentColor'
                    viewBox='0 0 24 24'
                  >
                    <path
                      strokeLinecap='round'
                      strokeLinejoin='round'
                      strokeWidth={2}
                      d='M6 18L18 6M6 6l12 12'
                    />
                  </svg>
                </button>
              </div>

              {/* 自动跳过和自动下一集开关 */}
              <div className='flex items-center justify-between space-x-4 mb-3 pb-3 border-b border-gray-600/40'>
                <label className='flex items-center text-xs text-gray-300 cursor-pointer group'>
                  <div className='relative'>
                    <input
                      type='checkbox'
                      checked={autoSkipEnabled}
                      onChange={(e) => {
                        const enabled = e.target.checked;
                        setAutoSkipEnabled(enabled);
                        localStorage.setItem('enableAutoSkip', String(enabled));

                        // 触发自定义事件，通知其他组件
                        window.dispatchEvent(
                          new StorageEvent('localStorage', {
                            key: 'enableAutoSkip',
                            newValue: String(enabled),
                            oldValue: String(!enabled),
                          })
                        );
                      }}
                      className='sr-only'
                    />
                    <div
                      className={`w-9 h-5 rounded-full transition-colors duration-200 ${
                        autoSkipEnabled ? 'bg-blue-600' : 'bg-gray-600'
                      }`}
                    >
                      <div
                        className={`w-4 h-4 bg-white rounded-full shadow-md transform transition-transform duration-200 ${
                          autoSkipEnabled ? 'translate-x-4' : 'translate-x-0.5'
                        }`}
                      />
                    </div>
                  </div>
                  <span className='ml-2 select-none'>自动跳过</span>
                </label>

                <label className='flex items-center text-xs text-gray-300 cursor-pointer group'>
                  <div className='relative'>
                    <input
                      type='checkbox'
                      checked={autoNextEpisodeEnabled}
                      onChange={(e) => {
                        const enabled = e.target.checked;
                        setAutoNextEpisodeEnabled(enabled);
                        localStorage.setItem(
                          'enableAutoNextEpisode',
                          String(enabled)
                        );

                        // 触发自定义事件，通知其他组件
                        window.dispatchEvent(
                          new StorageEvent('localStorage', {
                            key: 'enableAutoNextEpisode',
                            newValue: String(enabled),
                            oldValue: String(!enabled),
                          })
                        );
                      }}
                      className='sr-only'
                    />
                    <div
                      className={`w-9 h-5 rounded-full transition-colors duration-200 ${
                        autoNextEpisodeEnabled ? 'bg-blue-600' : 'bg-gray-600'
                      }`}
                    >
                      <div
                        className={`w-4 h-4 bg-white rounded-full shadow-md transform transition-transform duration-200 ${
                          autoNextEpisodeEnabled
                            ? 'translate-x-4'
                            : 'translate-x-0.5'
                        }`}
                      />
                    </div>
                  </div>
                  <span className='ml-2 select-none'>自动下一集</span>
                </label>
              </div>

              <div className='space-y-2 mt-3'>
                <div className='space-y-1'>
                  <div className='text-xs font-medium text-gray-100 flex items-center'>
                    <span className='mr-1'>🎬</span> 片头
                  </div>
                  <div className='grid grid-cols-[1fr_1fr_auto] gap-1'>
                    <div>
                      <label className='block text-xs text-gray-400'>
                        开始
                      </label>
                      <input
                        type='text'
                        value={batchSettings.openingStart}
                        onChange={(e) =>
                          setBatchSettings({
                            ...batchSettings,
                            openingStart: e.target.value,
                          })
                        }
                        className='w-full px-1.5 py-1 text-xs border border-gray-600/50 rounded bg-gray-800/80 text-gray-100 placeholder-gray-500'
                        placeholder='0:00'
                      />
                    </div>
                    <div>
                      <label className='block text-xs text-gray-400'>
                        结束
                      </label>
                      <input
                        type='text'
                        value={batchSettings.openingEnd}
                        onChange={(e) =>
                          setBatchSettings({
                            ...batchSettings,
                            openingEnd: e.target.value,
                          })
                        }
                        className='w-full px-1.5 py-1 text-xs border border-gray-600/50 rounded bg-gray-800/80 text-gray-100 placeholder-gray-500'
                        placeholder='1:30'
                      />
                    </div>
                    <div className='flex items-end'>
                      <button
                        onClick={() => {
                          if (artPlayerRef.current) {
                            const currentTime =
                              artPlayerRef.current.currentTime || 0;
                            setBatchSettings({
                              ...batchSettings,
                              openingEnd: formatTime(currentTime),
                            });
                          }
                        }}
                        className='px-2 py-1 bg-blue-600 hover:bg-blue-700 text-white rounded text-xs transition-colors shadow-sm flex items-center justify-center min-w-[32px] h-[26px]'
                        title='标记当前时间为片头结束时间'
                      >
                        <span className='text-xs'>📍</span>
                      </button>
                    </div>
                  </div>
                </div>

                <div className='space-y-1'>
                  <div className='text-xs font-medium text-gray-100 flex items-center'>
                    <span className='mr-1'>🎭</span> 片尾
                  </div>

                  <div className='flex gap-3 mb-1'>
                    <label className='flex items-center text-xs text-gray-300'>
                      <input
                        type='radio'
                        name='endingMode'
                        value='remaining'
                        checked={batchSettings.endingMode === 'remaining'}
                        onChange={(e) =>
                          setBatchSettings({
                            ...batchSettings,
                            endingMode: e.target.value,
                          })
                        }
                        className='w-2.5 h-2.5 mr-1 text-blue-600'
                      />
                      剩余
                    </label>
                    <label className='flex items-center text-xs text-gray-300'>
                      <input
                        type='radio'
                        name='endingMode'
                        value='absolute'
                        checked={batchSettings.endingMode === 'absolute'}
                        onChange={(e) =>
                          setBatchSettings({
                            ...batchSettings,
                            endingMode: e.target.value,
                          })
                        }
                        className='w-2.5 h-2.5 mr-1 text-blue-600'
                      />
                      绝对
                    </label>
                  </div>

                  <div className='grid grid-cols-[1fr_1fr_auto] gap-1'>
                    <div>
                      <label className='block text-xs text-gray-400'>
                        {batchSettings.endingMode === 'remaining'
                          ? '剩余'
                          : '开始'}
                      </label>
                      <input
                        type='text'
                        value={batchSettings.endingStart}
                        onChange={(e) =>
                          setBatchSettings({
                            ...batchSettings,
                            endingStart: e.target.value,
                          })
                        }
                        className='w-full px-1.5 py-1 text-xs border border-gray-600/50 rounded bg-gray-800/80 text-gray-100 placeholder-gray-500'
                        placeholder={
                          batchSettings.endingMode === 'remaining'
                            ? '2:00'
                            : '20:00'
                        }
                      />
                    </div>
                    <div>
                      <label className='block text-xs text-gray-400'>
                        结束
                      </label>
                      <input
                        type='text'
                        value={batchSettings.endingEnd}
                        onChange={(e) =>
                          setBatchSettings({
                            ...batchSettings,
                            endingEnd: e.target.value,
                          })
                        }
                        className='w-full px-1.5 py-1 text-xs border border-gray-600/50 rounded bg-gray-800/80 text-gray-100 placeholder-gray-500'
                        placeholder='留空'
                      />
                    </div>
                    <div className='flex items-end'>
                      <button
                        onClick={() => {
                          if (artPlayerRef.current && duration) {
                            const currentTime =
                              artPlayerRef.current.currentTime || 0;
                            if (batchSettings.endingMode === 'remaining') {
                              const remainingTime = duration - currentTime;
                              setBatchSettings({
                                ...batchSettings,
                                endingStart: formatTime(remainingTime),
                              });
                            } else {
                              setBatchSettings({
                                ...batchSettings,
                                endingStart: formatTime(currentTime),
                              });
                            }
                          }
                        }}
                        className='px-2 py-1 bg-purple-600 hover:bg-purple-700 text-white rounded text-xs transition-colors shadow-sm flex items-center justify-center min-w-[32px] h-[26px]'
                        title='标记当前时间为片尾开始时间'
                      >
                        <span className='text-xs'>📍</span>
                      </button>
                    </div>
                  </div>
                </div>
              </div>

              <div className='mt-2 p-2 bg-gray-700/40 backdrop-blur-sm rounded border border-gray-600/50'>
                <div className='text-xs text-gray-400 space-y-0.5'>
                  <div className='flex justify-between'>
                    <span>当前:</span>
                    <span>{formatTime(currentTime)}</span>
                  </div>
                  {duration > 0 && (
                    <div className='flex justify-between'>
                      <span>剩余:</span>
                      <span>{formatTime(duration - currentTime)}</span>
                    </div>
                  )}
                </div>
              </div>

              <div className='flex space-x-2 mt-3 pt-2 border-t border-gray-600/40'>
                <button
                  onClick={async () => {
                    const segments: SkipSegment[] = [];

                    // 添加片头设置
                    if (
                      batchSettings.openingStart &&
                      batchSettings.openingEnd
                    ) {
                      const start = timeToSeconds(batchSettings.openingStart);
                      const end = timeToSeconds(batchSettings.openingEnd);

                      if (start >= end) {
                        alert('片头开始时间必须小于结束时间');
                        return;
                      }

                      segments.push({
                        start,
                        end,
                        type: 'opening',
                        title: '片头',
                        autoSkip: true,
                      });
                    }

                    // 添加片尾设置
                    if (batchSettings.endingStart) {
                      const endingStartSeconds = timeToSeconds(
                        batchSettings.endingStart
                      );

                      if (batchSettings.endingMode === 'remaining') {
                        let actualStartSeconds = duration - endingStartSeconds;

                        if (actualStartSeconds < 0) {
                          actualStartSeconds = 0;
                        }

                        segments.push({
                          start: actualStartSeconds,
                          end: batchSettings.endingEnd
                            ? duration - timeToSeconds(batchSettings.endingEnd)
                            : duration,
                          type: 'ending',
                          title: `剩余${batchSettings.endingStart}时跳转下一集`,
                          autoSkip: true,
                          autoNextEpisode: true,
                          mode: 'remaining',
                          remainingTime: endingStartSeconds,
                        });
                      } else {
                        const actualStartSeconds = endingStartSeconds;
                        const actualEndSeconds = batchSettings.endingEnd
                          ? timeToSeconds(batchSettings.endingEnd)
                          : duration;

                        if (actualStartSeconds >= actualEndSeconds) {
                          alert('片尾开始时间必须小于结束时间');
                          return;
                        }

                        segments.push({
                          start: actualStartSeconds,
                          end: actualEndSeconds,
                          type: 'ending',
                          title: '片尾',
                          autoSkip: true,
                          autoNextEpisode: true,
                          mode: 'absolute',
                        });
                      }
                    }

                    if (segments.length === 0) {
                      alert('请至少设置片头或片尾时间');
                      return;
                    }

                    try {
                      const updatedConfig: EpisodeSkipConfig = {
                        source,
                        id,
                        title,
                        segments,
                        updated_time: Date.now(),
                      };

                      await saveSkipConfig(source, id, updatedConfig);
                      setSkipConfig(updatedConfig);
                      onSettingModeChange?.(false);

                      alert('跳过配置已保存');
                    } catch (err) {
                      alert('保存失败，请重试');
                    }
                  }}
                  className='flex-1 px-2 py-1.5 bg-green-600 hover:bg-green-700 text-white rounded text-xs font-medium transition-colors shadow-sm'
                >
                  保存
                </button>
                <button
                  onClick={handleCloseDialog}
                  className='flex-1 px-2 py-1.5 bg-gray-600 hover:bg-gray-700 text-white rounded text-xs font-medium transition-colors shadow-sm'
                >
                  取消
                </button>
              </div>

              {/* 分割线 */}
              <div className='my-2 border-t border-gray-600/40'></div>

              {/* 高级设置：单个片段模式 */}
              <details className='mb-1'>
                <summary className='cursor-pointer text-xs font-medium text-gray-400 hover:text-gray-200'>
                  高级设置
                </summary>
                <div className='mt-1 space-y-2 pl-2 border-l-2 border-gray-600/60'>
                  <div>
                    <label className='block text-xs font-medium mb-0.5 text-gray-200'>
                      类型
                    </label>
                    <select
                      value={newSegment.type || ''}
                      onChange={(e) =>
                        setNewSegment({
                          ...newSegment,
                          type: e.target.value as 'opening' | 'ending',
                        })
                      }
                      className='w-full px-1.5 py-1 text-xs border border-gray-600/50 rounded bg-gray-800/80 text-gray-100'
                    >
                      <option value=''>选择类型</option>
                      <option value='opening'>片头</option>
                      <option value='ending'>片尾</option>
                    </select>
                  </div>

                  <div className='grid grid-cols-2 gap-1'>
                    <div>
                      <label className='block text-xs font-medium mb-0.5 text-gray-200'>
                        开始时间 (秒)
                      </label>
                      <input
                        type='number'
                        value={newSegment.start || ''}
                        onChange={(e) =>
                          setNewSegment({
                            ...newSegment,
                            start: parseFloat(e.target.value),
                          })
                        }
                        className='w-full px-1.5 py-1 text-xs border border-gray-600/50 rounded bg-gray-800/80 text-gray-100'
                      />
                    </div>

                    <div>
                      <label className='block text-xs font-medium mb-0.5 text-gray-200'>
                        结束时间 (秒)
                      </label>
                      <input
                        type='number'
                        value={newSegment.end || ''}
                        onChange={(e) =>
                          setNewSegment({
                            ...newSegment,
                            end: parseFloat(e.target.value),
                          })
                        }
                        className='w-full px-1.5 py-1 text-xs border border-gray-600/50 rounded bg-gray-800/80 text-gray-100'
                      />
                    </div>
                  </div>

                  <button
                    onClick={async () => {
                      if (
                        !newSegment.start ||
                        !newSegment.end ||
                        !newSegment.type
                      ) {
                        alert('请填写完整的跳过片段信息');
                        return;
                      }

                      if (newSegment.start >= newSegment.end) {
                        alert('开始时间必须小于结束时间');
                        return;
                      }

                      try {
                        const segment: SkipSegment = {
                          start: newSegment.start,
                          end: newSegment.end,
                          type: newSegment.type as 'opening' | 'ending',
                          title:
                            newSegment.title ||
                            (newSegment.type === 'opening' ? '片头' : '片尾'),
                          autoSkip: true,
                          autoNextEpisode: newSegment.type === 'ending',
                        };

                        const updatedConfig: EpisodeSkipConfig = {
                          source,
                          id,
                          title,
                          segments: skipConfig?.segments
                            ? [...skipConfig.segments, segment]
                            : [segment],
                          updated_time: Date.now(),
                        };

                        await saveSkipConfig(source, id, updatedConfig);
                        setSkipConfig(updatedConfig);
                        setNewSegment({});

                        alert('跳过片段已保存');
                      } catch (err) {
                        alert('保存失败，请重试');
                      }
                    }}
                    className='w-full px-2 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded text-xs font-medium transition-colors shadow-sm'
                  >
                    添加片段
                  </button>
                </div>
              </details>

              {/* 显示已有片段 */}
              {skipConfig &&
                skipConfig.segments &&
                skipConfig.segments.length > 0 && (
                  <>
                    <div className='my-2 border-t border-gray-600/40'></div>
                    <div className='space-y-1'>
                      <h4 className='text-xs font-medium text-gray-200'>
                        已配置片段
                      </h4>
                      {skipConfig.segments.map((segment, index) => (
                        <div
                          key={index}
                          className='flex items-center justify-between p-1.5 bg-gray-50/80 dark:bg-gray-700/80 rounded text-xs'
                        >
                          <span className='text-gray-800 dark:text-gray-200 flex-1 mr-1'>
                            <div className='flex items-center space-x-1'>
                              <span className='font-medium text-[10px]'>
                                {segment.type === 'opening' ? '🎬' : '🎭'}
                              </span>
                              <span className='text-gray-600 dark:text-gray-400 text-[10px]'>
                                {formatTime(segment.start)}-
                                {formatTime(segment.end)}
                              </span>
                              {segment.autoSkip && (
                                <span className='px-1 bg-green-100 dark:bg-green-900 text-green-600 dark:text-green-400 rounded text-[10px]'>
                                  自动
                                </span>
                              )}
                            </div>
                          </span>
                          <button
                            onClick={async () => {
                              if (!skipConfig?.segments) return;

                              try {
                                const updatedSegments =
                                  skipConfig.segments.filter(
                                    (_, i) => i !== index
                                  );

                                if (updatedSegments.length === 0) {
                                  await deleteSkipConfig(source, id);
                                  setSkipConfig(null);
                                } else {
                                  const updatedConfig: EpisodeSkipConfig = {
                                    ...skipConfig,
                                    segments: updatedSegments,
                                    updated_time: Date.now(),
                                  };
                                  await saveSkipConfig(
                                    source,
                                    id,
                                    updatedConfig
                                  );
                                  setSkipConfig(updatedConfig);
                                }

                                alert('跳过片段已删除');
                              } catch (err) {
                                alert('删除失败，请重试');
                              }
                            }}
                            className='px-1 py-0.5 bg-red-500 hover:bg-red-600 text-white rounded text-[10px] transition-colors flex-shrink-0'
                            title='删除'
                          >
                            ×
                          </button>
                        </div>
                      ))}
                    </div>
                  </>
                )}
            </div>
          </div>
        </div>
      )}
      <style jsx>{`
        @keyframes fade-in {
          from {
            opacity: 0;
            transform: translateY(-10px);
          }
          to {
            opacity: 1;
            transform: translateY(0);
          }
        }
        .animate-fade-in {
          animation: fade-in 0.3s ease-out;
        }
      `}</style>
    </div>
  );
}

