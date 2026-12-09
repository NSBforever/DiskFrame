import React, { useState, useEffect, useRef, useCallback } from 'react'
import { imageCache } from './ImageCache'
import { useReducedMotionPref } from '../../hooks/useReducedMotionPref'
import {
  Play,
  Pause,
  Volume2,
  VolumeX,
  Maximize2,
  Minimize2,
  SkipBack,
  SkipForward,
  Music
} from 'lucide-react'
import { mediaUrl, withQuery } from '../../../../main/mediaUrl'
import { audioExts, videoExts } from '../../../../main/validation'

interface ScannedFile {
  path: string
  name: string
  ext: string
  size: number
  date: string
  year: string
  month: string
  lat: number | null
  lng: number | null
  drive: string
  favourited: number
  thumb: string | null
  /** The row's own volume: media URLs name it, so another volume's file at the same path is never shown. */
  volume_id?: string | null
}

interface ImageLoaderProps {
  file: ScannedFile
  list: ScannedFile[]
  rotation: number
  flipHorizontal: boolean
  scale: number
  translateX: number
  translateY: number
  onImageLoaded: (dimensions: { width: number; height: number }) => void
  onNext?: () => void
  onPrev?: () => void
  onFav?: (file: ScannedFile) => void
  onShowHelp?: () => void
  onToggleTheatre?: () => void
  /** Which player is showing this video (null while it starts), and whether it failed. */
  onPlayerChange?: (p: { mode: 'native' | 'stream' | 'mpv' | null; error: boolean }) => void
  /** The viewer's full screen (the window's, owned by MediaViewer). */
  onToggleFullscreen?: () => void
  isFullscreen?: boolean
  /** True during the close animation, before unmount - stop audio immediately
   * rather than letting it play through the animation. */
  isClosing?: boolean
  /** True while the viewer's opening animation is still in the air. Video is
   *  started hidden and paused, and only revealed once this is false. */
  holdVideo?: boolean
  /** The video is now on screen (native player revealed, or the fallback
   *  element playing, or failed) - the animation's poster can go. */
  onVideoRevealed?: () => void
}

const photoExts = ['.jpg', '.jpeg', '.png', '.webp', '.heic', '.heif']

function toUrl(p: string): string {
  return mediaUrl(p)
}

/** Activity anywhere in the player - DOM or mpv's own forwarded mouse-pos. */
export const VIEWER_ACTIVITY_EVENT = 'diskframe:viewer-activity'


/**
 * Why a file would not paint, and what to say about it.
 *
 * An <img> or <video> error is one event for several unrelated situations, and
 * they need different answers from the user: an unplugged drive comes back by
 * itself, a moved folder can be pointed at, a permission problem is about
 * access rather than absence, and a present, readable file that still will not
 * decode is a damaged file. 'undecodable' is the case the main process reports
 * as ok - the file is there and readable, so the failure was the decoder's.
 *
 * Deliberately never says "deleted". The record is kept either way; nothing
 * here removes a catalogue row or copies the file anywhere.
 */
type FailureKind =
  | 'missing'
  | 'folder-missing'
  | 'drive-offline'
  | 'volume-mismatch'
  | 'no-access'
  | 'undecodable'

const FAILURE_TEXT: Record<FailureKind, { title: string; detail: string }> = {
  missing: {
    title: 'Original unavailable',
    detail: 'The file is not on the drive any more. Its entry and preview are kept.'
  },
  'folder-missing': {
    title: 'Folder not found',
    detail: 'The folder this file was in is not where it was. It can be relinked from the gallery.'
  },
  'drive-offline': {
    title: 'Drive not connected',
    detail: 'Reconnect the drive this file is on and try again.'
  },
  'volume-mismatch': {
    title: 'Different volume at this letter',
    detail: 'Another device is mounted where this file was recorded, so it was not opened.'
  },
  'no-access': {
    title: 'Cannot be read',
    detail: 'The file is there but this account was refused access to it.'
  },
  undecodable: {
    title: 'Could not be displayed',
    detail: 'The file is present and readable, but its contents could not be decoded.'
  }
}

export const ImageLoader: React.FC<ImageLoaderProps> = ({
  file,
  list,
  rotation,
  flipHorizontal,
  scale,
  translateX,
  translateY,
  onImageLoaded,
  onNext,
  onPrev,
  onFav,
  onShowHelp,
  onToggleTheatre,
  onToggleFullscreen,
  isFullscreen = false,
  onPlayerChange,
  isClosing,
  holdVideo = false,
  onVideoRevealed
}) => {
  const [highResSrc, setHighResSrc] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [showSpinner, setShowSpinner] = useState(false)
  /** Null while the photo is fine. Set only once the main process has said why. */
  const [imgFailure, setImgFailure] = useState<FailureKind | null>(null)
  const [videoError, setVideoError] = useState(false)
  // Why a video failed, asked like a photo's: "missing from disk" was shown for
  // a damaged file that was right there, and for an unplugged drive alike.
  const [videoFailure, setVideoFailure] = useState<FailureKind>('undecodable')
  useEffect(() => {
    setVideoFailure('undecodable') // not the last file's reason
    if (!videoError) return
    let live = true
    window.api
      .mediaStatus(file.path, file.volume_id)
      .then((s) => {
        if (live) setVideoFailure(s.status !== 'ok' ? s.status : 'undecodable')
      })
      .catch(() => {
        /* no answer: the decode message is still honest */
      })
    return () => {
      live = false
    }
  }, [videoError, file.path])
  /**
   * Bumped by Retry, and in the load effect's deps so Retry re-runs the real
   * load rather than only clearing the message.
   *
   * Carries the path it belongs to so moving to the next file starts from zero
   * without a reset effect - a counter reset inside the effect that depends on
   * it would loop.
   */
  const [retry, setRetry] = useState<{ path: string; n: number }>({ path: '', n: 0 })
  const retryNonce = retry.path === file.path ? retry.n : 0

  const isPhoto = photoExts.includes(file.ext.toLowerCase())
  const isVideo = videoExts.includes(file.ext.toLowerCase())
  const isPdf = file.ext.toLowerCase() === '.pdf'
  const isAudio = audioExts.includes(file.ext.toLowerCase())
  const [audioTags, setAudioTags] =
    useState<Awaited<ReturnType<typeof window.api.getAudioTags>>>(null)
  // Chromium plays MP3, M4A/AAC, FLAC, WAV, OGG and Opus; not WMA.
  const [audioFailed, setAudioFailed] = useState(false)
  useEffect(() => {
    setAudioTags(null)
    setAudioFailed(false)
    if (!isAudio) return
    let live = true
    window.api
      .getAudioTags?.(file.path, file.volume_id)
      .then((t) => live && setAudioTags(t))
      .catch(() => {})
    return () => {
      live = false
    }
  }, [file.path, file.volume_id, isAudio])

  const videoRef = useRef<HTMLVideoElement>(null)
  const videoContainerRef = useRef<HTMLDivElement>(null)

  // Custom VLC-style video states & streaming pipeline
  const [videoMode, setVideoMode] = useState<'native' | 'stream' | 'mpv' | null>(null)
  const [videoUrl, setVideoUrl] = useState<string | null>(null)
  const [isBuffering, setIsBuffering] = useState(false)
  const [seekOffset, setSeekOffset] = useState(0)
  const mpvWidthRef = useRef<number | null>(null)
  const mpvHeightRef = useRef<number | null>(null)

  const [isPlaying, setIsPlaying] = useState(false)
  /** Played to its end and sitting on the last frame. The session is alive -
   *  mpv runs with --keep-open=yes - so this is a state, not a failure. */
  const [hasEnded, setHasEnded] = useState(false)
  /** mpv has decoded a frame of this file (it reported its size or position). */
  const [mpvFrameReady, setMpvFrameReady] = useState(false)
  /** This file's video has been put on screen; see the reveal effect. */
  const revealedRef = useRef(false)
  const [currentTime, setCurrentTime] = useState(0)
  const [duration, setDuration] = useState(0)
  const [volume, setVolume] = useState(1)
  const [isMuted, setIsMuted] = useState(false)
  const [playbackSpeed, setPlaybackSpeed] = useState(1.0)
  const [controlsVisible, setControlsVisible] = useState(true)
  const [pointerOverControls, setPointerOverControls] = useState(false)
  const [controlsFocused, setControlsFocused] = useState(false)
  const hideTimerRef = useRef<number | undefined>(undefined)
  // Last position mpv reported, so a repeated identical reading is not activity.
  const lastMpvMouseRef = useRef<{ x: number; y: number } | null>(null)
  // Last playback position seen, to tell playing from paused (see 'time-pos').
  const lastTimePosRef = useRef<number | null>(null)
  // Which preset the W / O subtitle cycles are currently on.
  const subBgRef = useRef(0)
  const subFgRef = useRef(0)
  const reducedMotion = useReducedMotionPref()

  // Single source of truth for "something happened, controls should be
  // visible for the next 3s" - both DOM mousemove and mpv's own forwarded
  // mouse-pos activity (see the mpv-property-change effect below) call this.
  const registerActivity = useCallback(() => {
    setControlsVisible(true)
    window.clearTimeout(hideTimerRef.current)
    hideTimerRef.current = window.setTimeout(() => setControlsVisible(false), 3000)
    // The viewer shell keeps its own chrome (back button, nav arrows) on a
    // separate timer and cannot see mpv's native surface either, so activity
    // has to be re-broadcast rather than kept local to this component.
    window.dispatchEvent(new Event(VIEWER_ACTIVITY_EVENT))
  }, [])

  // Show immediately when the player opens or the video changes, and cancel
  // any timer left over from the previous file.
  useEffect(() => {
    if (!isVideo) return
    lastTimePosRef.current = null
    lastMpvMouseRef.current = null
    registerActivity()
    return () => window.clearTimeout(hideTimerRef.current)
  }, [isVideo, file.path, registerActivity])

  // Decoded originals are large (tens of MB each). Holding them past the life
  // of the viewer is what let renderer memory climb across repeated open/close
  // cycles without ever coming back down.
  useEffect(() => {
    return () => imageCache.clear()
  }, [])

  // Preloading adjacent files
  useEffect(() => {
    const idx = list.findIndex((f) => f.path === file.path)
    if (idx === -1) return

    if (idx < list.length - 1) {
      const nextFile = list[idx + 1]
      if (photoExts.includes(nextFile.ext.toLowerCase())) {
        imageCache.preload(nextFile.path, mediaUrl(nextFile.path, nextFile.volume_id)).catch(() => {})
      }
    }

    if (idx > 0) {
      const prevFile = list[idx - 1]
      if (photoExts.includes(prevFile.ext.toLowerCase())) {
        imageCache.preload(prevFile.path, mediaUrl(prevFile.path, prevFile.volume_id)).catch(() => {})
      }
    }
  }, [file.path, list])

  // Load current file (Photos & Videos)
  useEffect(() => {
    setHighResSrc(null)
    setLoading(true)
    setShowSpinner(false)
    setImgFailure(null)
    setVideoError(false)

    // Reset video player states
    setVideoMode(null)
    setVideoUrl(null)
    setIsBuffering(false)
    setSeekOffset(0)
    setIsPlaying(false)
    setHasEnded(false)
    setMpvFrameReady(false)
    revealedRef.current = false
    setCurrentTime(0)
    setDuration(0)
    setVolume(1)
    setIsMuted(false)
    setPlaybackSpeed(1.0)

    const spinnerTimer = setTimeout(() => {
      setShowSpinner(true)
    }, 150)

    if (isPhoto) {
      // A decode and a status round trip both outlive a fast Next/Previous.
      // Without this, a slow answer for the photo just left could paint over
      // the one now on screen, or report its failure against it.
      let active = true
      // Retry has to actually re-request: Blink caches the failed response for
      // media:///<path>, so the same URL would resolve from that cache. The
      // media handler ignores a query string, which makes this a new URL for
      // the cache and the same file for the handler.
      const fullUrl = retryNonce > 0 ? withQuery(mediaUrl(file.path, file.volume_id), `retry=${retryNonce}`) : mediaUrl(file.path, file.volume_id)
      imageCache
        .preload(file.path + (retryNonce > 0 ? `#${retryNonce}` : ''), fullUrl)
        .then((img) => {
          if (!active) return
          clearTimeout(spinnerTimer)
          setHighResSrc(fullUrl)
          setLoading(false)
          setShowSpinner(false)
          onImageLoaded({ width: img.naturalWidth, height: img.naturalHeight })
        })
        .catch(async () => {
          if (!active) return
          clearTimeout(spinnerTimer)
          setLoading(false)
          setShowSpinner(false)
          // Ask why rather than guessing. 'ok' here means the file is present
          // and readable, so what failed was the decode.
          let kind: FailureKind = 'undecodable'
          try {
            const s = await window.api.mediaStatus(file.path, file.volume_id)
            if (s.status !== 'ok') kind = s.status
          } catch {
            /* no answer - the generic decode message is still honest */
          }
          if (!active) return
          setImgFailure(kind)
        })
      return () => {
        active = false
        clearTimeout(spinnerTimer)
      }
    } else if (isVideo) {
      clearTimeout(spinnerTimer)
      setLoading(false)
      setShowSpinner(false)
      setIsBuffering(true)

      mpvWidthRef.current = null
      mpvHeightRef.current = null

      let active = true

      // Listening from before the session exists. mpv reports its initial
      // width/height/time-pos the moment the pipe connects, which is before
      // playMpv() resolves and before the general listener below attaches -
      // those values were simply missed, so the frame size often never
      // arrived. The first of them also says a frame has been decoded, which
      // is when the hidden window can be revealed without showing black.
      const unbindFirstFrame = window.api.onMpvPropertyChange(({ name, value }) => {
        if (!active || typeof value !== 'number') return
        if (name === 'width') mpvWidthRef.current = value
        else if (name === 'height') mpvHeightRef.current = value
        else if (name !== 'time-pos') return
        if (mpvWidthRef.current && mpvHeightRef.current) {
          onImageLoaded({ width: mpvWidthRef.current, height: mpvHeightRef.current })
        }
        if (name === 'time-pos' || (mpvWidthRef.current && mpvHeightRef.current)) setMpvFrameReady(true)
      })

      const startPlayback = async () => {
        if (!videoContainerRef.current) {
          await new Promise((r) => setTimeout(r, 50))
        }

        if (!active || !videoContainerRef.current) return

        const rect = videoContainerRef.current.getBoundingClientRect()
        const bounds = {
          left: rect.left,
          top: rect.top,
          width: rect.width,
          height: rect.height
        }

        try {
          // Hidden and paused at its final bounds; revealed by the effect
          // below once the viewer has landed and a frame exists.
          await window.api.playMpv(file.path, bounds, { deferShow: true, volumeId: file.volume_id })
          if (!active) return
          setVideoMode('mpv')
          setIsBuffering(false)
          setIsPlaying(true)
        } catch (err) {
          console.error('[ImageLoader] mpv start failed, falling back to stream server:', err)
          if (!active) return
          window.api
            .getVideoPlayInfo(file.path)
            .then((info) => {
              if (!active) return
              setVideoMode(info.mode)
              setVideoUrl(info.url)
              if (info.duration > 0) {
                setDuration(info.duration)
              }
              setIsBuffering(false)
            })
            .catch((streamErr) => {
              console.error('[ImageLoader] Fallback stream failed:', streamErr)
              if (!active) return
              setVideoError(true)
              setIsBuffering(false)
            })
        }
      }

      startPlayback()

      // The backend died while the viewer still had a video open. Start it
       // again for this same file instead of leaving controls that send
       // commands into nothing - which is indistinguishable, on screen, from
       // controls that have stopped working.
      const unbindLost = window.api.onMpvSessionLost(() => {
        if (!active) return
        setRetry({ path: file.path, n: retryNonce + 1 })
      })

      const unbindError = window.api.onMpvError((errObj) => {
        console.error('[ImageLoader] mpv error event:', errObj.error)
        if (active) {
          window.api
            .getVideoPlayInfo(file.path)
            .then((info) => {
              if (!active) return
              setVideoMode(info.mode)
              setVideoUrl(info.url)
              if (info.duration > 0) setDuration(info.duration)
              setIsBuffering(false)
            })
            .catch(() => {
              if (!active) return
              setVideoError(true)
              setIsBuffering(false)
            })
        }
      })

      return () => {
        active = false
        clearTimeout(spinnerTimer)
        unbindFirstFrame()
        unbindLost()
        unbindError()
        window.api.closeMpv()
        window.api.stopVideoStream().catch(() => {})
      }
    } else {
      clearTimeout(spinnerTimer)
      setLoading(false)
      setShowSpinner(false)
    }

    return () => {
      clearTimeout(spinnerTimer)
    }
  }, [file.path, isPhoto, isVideo, onImageLoaded, retryNonce])

  useEffect(() => {
    onPlayerChange?.({ mode: isVideo ? videoMode : null, error: isVideo && videoError })
  }, [isVideo, videoMode, videoError, onPlayerChange])

  // Put the video on screen once the viewer has landed and there is a frame to
  // show - never before, so the opening animation and its poster are not
  // covered by a black native window, and the sound does not start under them.
  // A file mpv is slow to report on is revealed anyway after a short wait
  // rather than left hidden.
  useEffect(() => {
    if (!isVideo || holdVideo || revealedRef.current) return
    const reveal = (): void => {
      if (revealedRef.current) return
      revealedRef.current = true
      if (videoMode === 'mpv') window.api.revealMpv()
      onVideoRevealed?.()
    }
    if (videoError) return reveal()
    if (videoMode === 'mpv') {
      if (mpvFrameReady) return reveal()
      const t = window.setTimeout(reveal, 2500)
      return () => window.clearTimeout(t)
    }
    // The fallback <video> lives in this window, so it is already layered
    // correctly; it counts as revealed once it has something to show.
    return undefined
  }, [isVideo, holdVideo, videoMode, mpvFrameReady, videoError, onVideoRevealed])

  // Synchronize mpv window bounds on resize
  useEffect(() => {
    if (videoMode !== 'mpv' || !videoContainerRef.current) return

    const observer = new ResizeObserver((entries) => {
      const entry = entries[0]
      if (!entry) return
      const rect = entry.target.getBoundingClientRect()
      window.api.resizeMpv({
        left: rect.left,
        top: rect.top,
        width: rect.width,
        height: rect.height
      })
    })

    observer.observe(videoContainerRef.current)

    return () => {
      observer.disconnect()
    }
  }, [videoMode])

  // Sync mpv properties with React state
  useEffect(() => {
    if (videoMode !== 'mpv') return

    const unbindChange = window.api.onMpvPropertyChange(({ name, value }) => {
      switch (name) {
        case 'time-pos':
          if (typeof value === 'number') {
            // A position that moved forward means it is playing.
            //
            // `pause` is an edge-triggered property: mpv emits its current
            // value when the property is observed, which happens as the socket
            // connects - before this listener exists. That first value was the
            // only one that would ever arrive for a file played straight
            // through, so isPlaying stayed false for the whole video. Nothing
            // visibly broke except that `forceVisible` kept the controls
            // pinned on, so they never faded during playback. time-pos is
            // continuous, so deriving from it recovers the state we missed; an
            // explicit pause event still wins, because a paused player stops
            // advancing.
            const prev = lastTimePosRef.current
            lastTimePosRef.current = value
            if (prev !== null && value > prev) setIsPlaying(true)
            setCurrentTime(value)
          }
          break
        case 'duration':
          if (typeof value === 'number') {
            setDuration(value)
          }
          break
        case 'pause':
          if (typeof value === 'boolean') {
            setIsPlaying(!value)
          }
          break
        case 'ended':
          // Explicit, rather than inferred from pause - mpv pauses itself when
          // a file ends, and "the user paused" and "it finished" need
          // different buttons and different behaviour from Play.
          if (typeof value === 'boolean') {
            setHasEnded(value)
            if (value) {
              setIsPlaying(false)
              lastTimePosRef.current = null
            }
          }
          break
        case 'volume':
          if (typeof value === 'number') {
            setVolume(value / 100)
          }
          break
        case 'mute':
          if (typeof value === 'boolean') {
            setIsMuted(value)
          }
          break
        case 'speed':
          if (typeof value === 'number') {
            setPlaybackSpeed(value)
          }
          break
        case 'mouse-pos': {
          // mpv's own embedded window forwards its mouse activity here since
          // it never reaches the DOM directly (see mpvManager.ts).
          //
          // The property updates whether or not the pointer actually moved, so
          // treating every update as activity restarted the hide timer forever
          // and the controls never faded during playback - measured: 10s idle
          // with the cursor parked off the window, bar still visible. Only a
          // changed position counts.
          const pos = value as { x?: number; y?: number } | null
          const x = pos && typeof pos.x === 'number' ? pos.x : null
          const y = pos && typeof pos.y === 'number' ? pos.y : null
          if (x !== null && y !== null) {
            const last = lastMpvMouseRef.current
            if (!last || last.x !== x || last.y !== y) {
              lastMpvMouseRef.current = { x, y }
              // The first reading establishes a baseline rather than counting
              // as movement, otherwise opening a file over the player would
              // immediately look like activity.
              if (last) registerActivity()
            }
          }
          break
        }
        case 'width':
          if (typeof value === 'number') {
            mpvWidthRef.current = value
            if (mpvHeightRef.current) {
              onImageLoaded({ width: value, height: mpvHeightRef.current })
            }
          }
          break
        case 'height':
          if (typeof value === 'number') {
            mpvHeightRef.current = value
            if (mpvWidthRef.current) {
              onImageLoaded({ width: mpvWidthRef.current, height: value })
            }
          }
          break
      }
    })

    return () => {
      unbindChange()
    }
  }, [videoMode, onImageLoaded, registerActivity])

  // Time Updates & Metadata Loaded Binds
  const handleTimeUpdate = () => {
    if (videoRef.current) {
      const liveTime = videoRef.current.currentTime
      if (videoMode === 'stream') {
        setCurrentTime(seekOffset + liveTime)
      } else {
        setCurrentTime(liveTime)
      }
    }
  }

  const handleLoadedMetadata = () => {
    if (videoRef.current) {
      if (videoRef.current.duration && !isNaN(videoRef.current.duration) && videoRef.current.duration !== Infinity) {
        setDuration(videoRef.current.duration)
      }
      onImageLoaded({
        width: videoRef.current.videoWidth,
        height: videoRef.current.videoHeight
      })
    }
  }

  // Play/Pause callbacks
  const togglePlay = useCallback(() => {
    if (videoMode === 'mpv') {
      window.api.sendMpvCommand('set_property', ['pause', isPlaying])
    } else {
      if (!videoRef.current) return
      if (videoRef.current.paused) {
        videoRef.current.play().then(() => setIsPlaying(true)).catch((err) => console.error(err))
      } else {
        videoRef.current.pause()
        setIsPlaying(false)
      }
    }
  }, [videoMode, isPlaying])

  // Stop audio immediately on close request, rather than letting it play
  // through the ~320ms close animation before unmount actually tears it down.
  useEffect(() => {
    if (!isClosing || !isVideo) return
    if (videoMode === 'mpv') {
      window.api.sendMpvCommand('set_property', ['pause', true])
    } else if (videoRef.current) {
      videoRef.current.pause()
    }
  }, [isClosing, isVideo, videoMode])

  const handlePlay = () => setIsPlaying(true)
  const handlePause = () => setIsPlaying(false)

  // Seek bar hover preview & drag seek handlers
  const [hoverTime, setHoverTime] = useState<number | null>(null)
  const [hoverX, setHoverX] = useState<number>(0)
  const [isDraggingSeek, setIsDraggingSeek] = useState(false)
  const [volumeHovered, setVolumeHovered] = useState(false)
  const [showSpeedMenu, setShowSpeedMenu] = useState(false)

  const handleSeekBarMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect()
    const x = e.clientX - rect.left
    const pct = Math.max(0, Math.min(1, x / rect.width))
    const time = pct * duration
    setHoverTime(time)
    setHoverX(x)
  }

  const handleSeekBarMouseLeave = () => {
    setHoverTime(null)
  }

  const handleSeekBarMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    setIsDraggingSeek(true)
    const rect = e.currentTarget.getBoundingClientRect()
    const x = e.clientX - rect.left
    const pct = Math.max(0, Math.min(1, x / rect.width))
    const targetTime = pct * duration
    setCurrentTime(targetTime)

    if (videoMode === 'mpv') {
      window.api.sendMpvCommand('seek', [targetTime, 'absolute'])
    } else if (videoMode === 'native') {
      if (videoRef.current) videoRef.current.currentTime = targetTime
    } else if (videoMode === 'stream') {
      setIsBuffering(true)
      setSeekOffset(targetTime)
      window.api.getVideoPlayInfo(file.path, targetTime)
        .then((info) => {
          setVideoUrl(info.url)
          setIsBuffering(false)
          if (videoRef.current) videoRef.current.play().catch(() => {})
        })
        .catch(() => setIsBuffering(false))
    }
  }

  useEffect(() => {
    if (!isDraggingSeek) return

    const handleMouseMove = (e: MouseEvent) => {
      const seekBar = document.getElementById('youtube-seek-bar')
      if (!seekBar) return
      const rect = seekBar.getBoundingClientRect()
      const x = e.clientX - rect.left
      const pct = Math.max(0, Math.min(1, x / rect.width))
      const targetTime = pct * duration
      setCurrentTime(targetTime)
    }

    const handleMouseUp = (e: MouseEvent) => {
      setIsDraggingSeek(false)
      const seekBar = document.getElementById('youtube-seek-bar')
      if (!seekBar) return
      const rect = seekBar.getBoundingClientRect()
      const x = e.clientX - rect.left
      const pct = Math.max(0, Math.min(1, x / rect.width))
      const targetTime = pct * duration

      if (videoMode === 'mpv') {
        window.api.sendMpvCommand('seek', [targetTime, 'absolute'])
      } else if (videoMode === 'native') {
        if (videoRef.current) videoRef.current.currentTime = targetTime
      } else if (videoMode === 'stream') {
        setIsBuffering(true)
        setSeekOffset(targetTime)
        window.api.getVideoPlayInfo(file.path, targetTime)
          .then((info) => {
            setVideoUrl(info.url)
            setIsBuffering(false)
            if (videoRef.current) videoRef.current.play().catch(() => {})
          })
          .catch(() => setIsBuffering(false))
      }
    }

    window.addEventListener('mousemove', handleMouseMove)
    window.addEventListener('mouseup', handleMouseUp)
    return () => {
      window.removeEventListener('mousemove', handleMouseMove)
      window.removeEventListener('mouseup', handleMouseUp)
    }
  }, [isDraggingSeek, duration, videoMode, file.path])

  // Volume slider & Mute toggle binds
  const handleVolumeChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = Number(e.target.value)
    setVolume(val)
    const isM = val === 0
    setIsMuted(isM)
    if (videoMode === 'mpv') {
      window.api.sendMpvCommand('set_property', ['volume', val * 100])
      window.api.sendMpvCommand('set_property', ['mute', isM])
    } else {
      if (!videoRef.current) return
      videoRef.current.volume = val
      videoRef.current.muted = isM
    }
  }

  const toggleMute = useCallback(() => {
    const nextMute = !isMuted
    setIsMuted(nextMute)
    if (videoMode === 'mpv') {
      window.api.sendMpvCommand('set_property', ['mute', nextMute])
    } else {
      if (!videoRef.current) return
      videoRef.current.muted = nextMute
    }
  }, [isMuted, videoMode])

  // Playback multiplier rate selection
  const handleSpeedChange = (rate: number) => {
    setPlaybackSpeed(rate)
    if (videoMode === 'mpv') {
      window.api.sendMpvCommand('set_property', ['speed', rate])
    } else {
      if (!videoRef.current) return
      videoRef.current.playbackRate = rate
    }
  }

  const toggleFullscreen = useCallback(() => onToggleFullscreen?.(), [onToggleFullscreen])

  // DOM mousemove anywhere over the player counts as activity. This covers
  // the chrome/toolbar area and the native/stream <video> path; the mpv path
  // is covered separately via the mouse-pos forwarding above.
  useEffect(() => {
    if (!isVideo) return
    const container = videoContainerRef.current
    if (!container) return
    container.addEventListener('mousemove', registerActivity)
    return () => container.removeEventListener('mousemove', registerActivity)
  }, [isVideo, registerActivity])

  // Conditions that must keep the controls visible regardless of the timer:
  // paused, actively seeking, pointer resting over the controls themselves,
  // the speed menu open, or a control focused via keyboard. When none of
  // these hold anymore, that's the moment interaction "ends" - restart the
  // timer fresh from now rather than leaving whatever was left of the old one.
  const forceVisible = !isPlaying || isDraggingSeek || pointerOverControls || showSpeedMenu || controlsFocused
  useEffect(() => {
    if (!isVideo) return
    if (forceVisible) {
      window.clearTimeout(hideTimerRef.current)
      setControlsVisible(true)
    } else {
      registerActivity()
    }
  }, [isVideo, forceVisible, registerActivity])

  // Idle-playback cursor hiding, restored immediately on any activity.
  const hideCursor = isVideo && isPlaying && !controlsVisible && !forceVisible

  // The one keyboard table for video.
  //
  // The MAIN window holds focus during playback, so the whole table lives here
  // and drives mpv directly; any key that lands in the overlay window is
  // relayed back to this same handler. That is what keeps one press to one
  // action rather than Electron, React and mpv each reacting to it.
  //
  // Feedback has to be drawn by the overlay, which is the only surface that
  // can appear over the native video, so each action pushes a toast there.
  useEffect(() => {
    if (!isVideo) return

    const mpv = (c: string, a: unknown[] = []): void => {
      void window.api.sendMpvCommand(c, a as never[])
    }
    const say = (toast?: string): void => {
      window.api.setOverlayMeta?.({ toast, show: true })
      registerActivity()
    }
    /** Absolute seek that works on every backend, clamped to the file. */
    const seekTo = (t: number, label?: string): void => {
      const next = Math.max(0, Math.min(duration || Number.MAX_SAFE_INTEGER, t))
      setCurrentTime(next)
      if (videoMode === 'mpv') mpv('seek', [next, 'absolute'])
      else if (videoMode === 'native' && videoRef.current) videoRef.current.currentTime = next
      else if (videoMode === 'stream') {
        setIsBuffering(true)
        setSeekOffset(next)
        void window.api.getVideoPlayInfo(file.path, next)
      }
      say(label)
    }
    const setVol = (v: number): void => {
      const next = Math.max(0, Math.min(100, Math.round(v)))
      setVolume(next / 100)
      if (videoMode === 'mpv') {
        mpv('set_property', ['volume', next])
        mpv('set_property', ['mute', false])
      } else if (videoRef.current) {
        videoRef.current.volume = next / 100
        videoRef.current.muted = false
      }
      setIsMuted(false)
      say('Volume ' + next + '%')
    }
    const setRate = (r: number): void => {
      const next = Math.max(0.25, Math.min(4, Math.round(r * 100) / 100))
      setPlaybackSpeed(next)
      if (videoMode === 'mpv') mpv('set_property', ['speed', next])
      else if (videoRef.current) videoRef.current.playbackRate = next
      say(next + 'x')
    }
    /** mpv-only capabilities. Everything else says so instead of no-opping. */
    const mpvOnly = (label: string, run: () => void): void => {
      if (videoMode === 'mpv') run()
      else say(label + ' needs the mpv player')
    }

    const SPEEDS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]
    const SUB_BG = ['#000000CC', '#00000000', '#FFFFFFCC']
    const SUB_FG = ['#FFFFFF', '#FFFF00', '#00FFFF']

    const onKey = (e: KeyboardEvent): void => {
      // Typing, or working a focused control that has its own key behaviour.
      const el = document.activeElement as HTMLElement | null
      if (
        el &&
        (el.tagName === 'INPUT' ||
          el.tagName === 'TEXTAREA' ||
          el.tagName === 'SELECT' ||
          el.getAttribute('contenteditable') === 'true' ||
          el.getAttribute('role') === 'slider')
      ) {
        return
      }

      const k = e.key
      const shift = e.shiftKey
      const ctrl = e.ctrlKey || e.metaKey
      let handled = true

      // Toggles ignore auto-repeat; seeking and volume are meant to repeat.
      const isToggle = k === ' ' || k === 'k' || k === 'K' || k === 'm' || k === 'M'
      if (e.repeat && isToggle) return

      if (ctrl && (k === 'l' || k === 'L')) {
        onFav?.(file)
        say('Favourite toggled')
      } else if (k === ' ' || k === 'k' || k === 'K') {
        togglePlay()
        say(isPlaying ? 'Paused' : 'Play')
      } else if (k === 'j' || k === 'J') seekTo(currentTime - 10, '-10s')
      else if (k === 'l' || k === 'L') seekTo(currentTime + 10, '+10s')
      // Ctrl+arrows change video; plain and Shift+arrows seek inside this one.
      else if (ctrl && (k === 'ArrowRight' || k === 'ArrowLeft')) {
        if (!e.repeat) (k === 'ArrowRight' ? onNext : onPrev)?.()
      } else if (shift && k === 'ArrowLeft') seekTo(currentTime - 10, '-10s')
      else if (shift && k === 'ArrowRight') seekTo(currentTime + 10, '+10s')
      else if (k === 'ArrowLeft') seekTo(currentTime - 5, '-5s')
      else if (k === 'ArrowRight') seekTo(currentTime + 5, '+5s')
      else if (k === 'ArrowUp') setVol(volume * 100 + 5)
      else if (k === 'ArrowDown') setVol(volume * 100 - 5)
      else if (k === 'm' || k === 'M') {
        toggleMute()
        say(isMuted ? 'Unmuted' : 'Muted')
      } else if (shift && (k === 'P' || k === 'p')) {
        onPrev?.()
      } else if (shift && (k === 'N' || k === 'n')) {
        onNext?.()
      } else if (k === '0' || k === 'Home') seekTo(0, 'Start')
      else if (k >= '1' && k <= '9') {
        const pct = Number(k) * 10
        seekTo(((duration || 0) * pct) / 100, pct + '%')
      } else if (k === 'f' || k === 'F') {
        toggleFullscreen()
        say('Fullscreen')
      } else if (k === 'c' || k === 'C') {
        mpvOnly('Subtitles', () => {
          mpv('cycle', ['sub'])
          say('Subtitles')
        })
      } else if (k === '+' || k === '=') {
        mpvOnly('Subtitle size', () => {
          mpv('add', ['sub-scale', 0.1])
          say('Subtitle size +')
        })
      } else if (k === '-' || k === '_') {
        mpvOnly('Subtitle size', () => {
          mpv('add', ['sub-scale', -0.1])
          say('Subtitle size -')
        })
      } else if (k === 'w' || k === 'W') {
        mpvOnly('Subtitle background', () => {
          subBgRef.current = (subBgRef.current + 1) % SUB_BG.length
          mpv('set_property', ['sub-back-color', SUB_BG[subBgRef.current]])
          say('Subtitle background')
        })
      } else if (k === 'o' || k === 'O') {
        // The LETTER o. The digit 0 seeks to the start and is handled above.
        mpvOnly('Subtitle colour', () => {
          subFgRef.current = (subFgRef.current + 1) % SUB_FG.length
          mpv('set_property', ['sub-color', SUB_FG[subFgRef.current]])
          say('Subtitle colour')
        })
      } else if (shift && (k === '.' || k === '>')) {
        const i = SPEEDS.indexOf(playbackSpeed)
        setRate(SPEEDS[Math.min(SPEEDS.length - 1, (i < 0 ? 3 : i) + 1)])
      } else if (shift && (k === ',' || k === '<')) {
        const i = SPEEDS.indexOf(playbackSpeed)
        setRate(SPEEDS[Math.max(0, (i < 0 ? 3 : i) - 1)])
      } else if (k === '.' || k === ',') {
        if (isPlaying) say('Pause first to step frames')
        else
          mpvOnly('Frame stepping', () => {
            mpv(k === '.' ? 'frame-step' : 'frame-back-step', [])
            say(k === '.' ? 'Frame +1' : 'Frame -1')
          })
      } else if (k === '?') {
        onShowHelp?.()
      } else if (k === 't' || k === 'T') {
        onToggleTheatre?.()
      } else {
        handled = false
      }

      if (handled) {
        e.preventDefault()
        e.stopPropagation()
        e.stopImmediatePropagation()
      }
    }

    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [
    isVideo,
    videoMode,
    file,
    currentTime,
    duration,
    volume,
    isMuted,
    isPlaying,
    playbackSpeed,
    togglePlay,
    toggleMute,
    toggleFullscreen,
    registerActivity,
    onNext,
    onPrev,
    onFav,
    onShowHelp,
    onToggleTheatre
  ])

  const formatTime = (secs: number) => {
    if (isNaN(secs)) return '0:00'
    const m = Math.floor(secs / 60)
    const s = Math.floor(secs % 60)
    return `${m}:${s < 10 ? '0' : ''}${s}`
  }

  const showControls = controlsVisible || forceVisible

  const thumbSrc = file.thumb ? toUrl(file.thumb) : null
  const mediaSrc = mediaUrl(file.path, file.volume_id)

  const transformStyle = `translate(${translateX}px, ${translateY}px) scale(${scale}) rotate(${rotation}deg) ${flipHorizontal ? 'scaleX(-1)' : ''}`

  return (
    <div
      style={{
        position: 'relative',
        width: '100%',
        height: '100%',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        overflow: 'hidden'
      }}
    >
      {/* Delayed Loading Spinner */}
      {showSpinner && loading && (
        <div
          style={{
            position: 'absolute',
            zIndex: 10,
            width: '40px',
            height: '40px',
            border: '3px solid rgba(255,255,255,0.1)',
            borderTop: '3px solid #e11d2e',
            borderRadius: '50%',
            animation: 'tileSpin 0.8s linear infinite'
          }}
        />
      )}

      {/* Render Photo */}
      {isPhoto && (
        <div
          style={{
            transform: transformStyle,
            transformOrigin: 'center',
            transition: 'transform 0.15s cubic-bezier(0.16, 1, 0.3, 1)',
            // Definite size, not max-*. A percentage max-height resolves
            // against the parent's height, and this wrapper's height was auto,
            // so maxHeight:100% on the <img> computed to `none` and only the
            // width ever constrained it. A 5616x3744 photo fitted to width in
            // a 1267x764 stage rendered 1267x845 and lost 81px off the top and
            // bottom to overflow:hidden - the crop in the recording.
            width: '100%',
            height: '100%',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            willChange: 'transform'
          }}
        >
          {imgFailure ? (
            // The cached preview is a real picture of this file and it is
            // already on disk, so it is shown rather than a warning triangle -
            // labelled, so it is never mistaken for the original.
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '14px',
                maxWidth: '100%',
                maxHeight: '100%'
              }}
            >
              {thumbSrc && (
                <img
                  src={thumbSrc}
                  alt=""
                  style={{
                    maxWidth: '100%',
                    maxHeight: '55vh',
                    objectFit: 'contain',
                    borderRadius: '6px',
                    opacity: 0.55
                  }}
                />
              )}
              <div style={{ fontSize: '15px', fontWeight: 600, color: 'var(--app-fg, #e8e8ea)' }}>
                {FAILURE_TEXT[imgFailure].title}
              </div>
              <div
                style={{
                  fontSize: '13px',
                  lineHeight: 1.5,
                  maxWidth: '380px',
                  textAlign: 'center',
                  color: 'var(--app-fg-dim, #8a8a8f)'
                }}
              >
                {FAILURE_TEXT[imgFailure].detail}
                {thumbSrc ? ' The preview above is the one DiskFrame already had.' : ''}
              </div>
              <button
                type="button"
                onClick={() => setRetry({ path: file.path, n: retryNonce + 1 })}
                style={{
                  marginTop: '2px',
                  padding: '7px 18px',
                  fontSize: '13px',
                  borderRadius: '999px',
                  border: '1px solid var(--app-border, rgba(255,255,255,0.18))',
                  background: 'var(--app-glass, rgba(255,255,255,0.08))',
                  color: 'var(--app-fg, #e8e8ea)',
                  cursor: 'pointer'
                }}
              >
                Retry
              </button>
            </div>
          ) : (
            <>
              {loading && thumbSrc && (
                <img
                  src={thumbSrc}
                  style={{
                    position: 'absolute',
                    maxWidth: '100%',
                    maxHeight: '100%',
                    objectFit: 'contain',
                    filter: 'blur(10px)'
                  }}
                />
              )}
              {highResSrc && (
                <img
                  src={highResSrc}
                  // What the opening animation lands on and the closing one
                  // leaves from: the photo's real on-screen rectangle.
                  data-viewer-media=""
                  style={{
                    maxWidth: '100%',
                    maxHeight: '100%',
                    objectFit: 'contain',
                    opacity: loading ? 0 : 1,
                    transition: 'opacity 0.25s ease'
                  }}
                />
              )}
            </>
          )}
        </div>
      )}

      {/* Render Universal HTML5 / Streamed Video */}
      {isVideo && (
        <div
          ref={videoContainerRef}
          style={{
            transform: transformStyle,
            transformOrigin: 'center',
            maxWidth: '100%',
            maxHeight: '100%',
            width: '100%',
            height: '100%',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            position: 'relative',
            background: videoMode === 'mpv' ? 'transparent' : '#000',
            cursor: hideCursor ? 'none' : 'default'
          }}
        >
          {/* Three states, not two. videoMode and videoUrl are both null from
              the moment a file is opened until the probe resolves, so an
              error-or-player choice made the ERROR CARD the default rendering
              of the loading state: every video flashed "Media file could not
              be loaded or is missing from disk" a few hundred ms before it
              played perfectly well. The error is shown only once something has
              actually failed. */}
          {videoError ? (
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '16px',
                padding: '40px',
                background: 'var(--app-surface, var(--app-surface, #111114))',
                borderRadius: '4px',
                border: '1px solid rgba(255, 255, 255, 0.04)'
              }}
            >
              <div style={{ fontSize: '64px' }}>&#127916;</div>
              <div style={{ fontSize: '15px', fontWeight: 600, color: 'var(--app-fg, #f2f2f0)' }}>{file.name}</div>
              <div style={{ fontSize: '13px', fontWeight: 600, color: 'var(--app-fg, #f2f2f0)' }}>
                {videoFailure === 'undecodable' ? 'Could not be played' : FAILURE_TEXT[videoFailure].title}
              </div>
              <div style={{ fontSize: '12px', color: 'var(--app-fg-dim, #8a8a8f)', maxWidth: '360px', textAlign: 'center' }}>
                {videoFailure === 'undecodable'
                  ? 'The video is on the drive and readable, but it is damaged or its contents could not be decoded.'
                  : FAILURE_TEXT[videoFailure].detail}
              </div>
            </div>
          ) : (videoMode === 'mpv' || videoUrl) ? (
            <>
              {videoMode === 'mpv' ? (
                <div style={{ width: '100%', height: '100%', background: 'transparent' }} />
              ) : (
                <video
                  ref={videoRef}
                  src={videoUrl || undefined}
                  autoPlay
                  onLoadedMetadata={handleLoadedMetadata}
                  onTimeUpdate={handleTimeUpdate}
                  onPlay={handlePlay}
                  onPause={handlePause}
                  onWaiting={() => setIsBuffering(true)}
                  onPlaying={() => {
                    setIsBuffering(false)
                    if (!revealedRef.current) {
                      revealedRef.current = true
                      onVideoRevealed?.()
                    }
                  }}
                  onError={() => setVideoError(true)}
                  data-viewer-media=""
                  style={{
                    maxWidth: '100%',
                    maxHeight: '100%',
                    objectFit: 'contain'
                  }}
                />
              )}

              {/* Buffering Spinner */}
              {isBuffering && (
                <div
                  style={{
                    position: 'absolute',
                    inset: 0,
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '12px',
                    background: 'rgba(0,0,0,0.5)',
                    zIndex: 10
                  }}
                >
                  <div
                    style={{
                      width: '36px',
                      height: '36px',
                      border: '3px solid rgba(255,255,255,0.1)',
                      borderTop: '3px solid #e11d2e',
                      borderRadius: '50%',
                      animation: 'tileSpin 0.8s linear infinite'
                    }}
                  />
                  <div
                    style={{
                      fontSize: '10px',
                      color: '#e11d2e',
                      textTransform: 'uppercase',
                      letterSpacing: '1px',
                      fontWeight: 700
                    }}
                  >
                    {videoMode === 'stream' ? 'Transcoding Stream...' : 'Buffering...'}
                  </div>
                </div>
              )}

              {/* Controls for the fallback <video> only: in mpv mode the overlay
                  inside mpv's window is the player's one set of controls. */}
              {videoMode !== 'mpv' && (
              <div
                className="media-viewer-controls"
                onMouseEnter={() => setPointerOverControls(true)}
                onMouseLeave={() => setPointerOverControls(false)}
                onFocus={() => setControlsFocused(true)}
                onBlur={() => setControlsFocused(false)}
                style={{
                  position: 'absolute',
                  bottom: 0,
                  left: 0,
                  right: 0,
                  height: '100px',
                  background: 'linear-gradient(to top, rgba(0, 0, 0, 0.9) 0%, rgba(0, 0, 0, 0.4) 50%, transparent 100%)',
                  padding: '0 20px 20px 20px',
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'flex-end',
                  opacity: showControls ? 1 : 0,
                  transform: reducedMotion || showControls ? 'translateY(0)' : 'translateY(8px)',
                  transition: reducedMotion
                    ? 'opacity 0.2s linear'
                    : 'opacity 0.2s cubic-bezier(0.22, 1, 0.36, 1), transform 0.2s cubic-bezier(0.22, 1, 0.36, 1)',
                  zIndex: 200,
                  pointerEvents: showControls ? 'auto' : 'none',
                  userSelect: 'none',
                  boxSizing: 'border-box'
                }}
              >
                <style>{`
                  #youtube-seek-bar:hover .seek-bar-track {
                    height: 6px !important;
                  }
                  #youtube-seek-bar:hover .seek-bar-scrubber {
                    transform: translate(-50%, -50%) scale(1) !important;
                  }
                `}</style>
                {/* Seek Bar */}
                <div
                  id="youtube-seek-bar"
                  onMouseMove={handleSeekBarMouseMove}
                  onMouseLeave={handleSeekBarMouseLeave}
                  onMouseDown={handleSeekBarMouseDown}
                  style={{
                    width: '100%',
                    height: '16px',
                    display: 'flex',
                    alignItems: 'center',
                    cursor: 'pointer',
                    position: 'relative',
                    marginBottom: '4px'
                  }}
                >
                  {/* Background track */}
                  <div
                    className="seek-bar-track"
                    style={{
                      width: '100%',
                      height: '4px',
                      background: 'rgba(255, 255, 255, 0.2)',
                      borderRadius: '2px',
                      position: 'relative',
                      transition: 'height 0.1s ease-in-out'
                    }}
                  >
                    {/* Playback Progress (Red fill) */}
                    <div
                      style={{
                        height: '100%',
                        width: `${duration ? (currentTime / duration) * 100 : 0}%`,
                        background: '#e11d2e',
                        borderRadius: '2px',
                        position: 'absolute',
                        left: 0,
                        top: 0
                      }}
                    />
                    {/* Scrubber knob */}
                    <div
                      className="seek-bar-scrubber"
                      style={{
                        position: 'absolute',
                        left: `${duration ? (currentTime / duration) * 100 : 0}%`,
                        top: '50%',
                        transform: isDraggingSeek ? 'translate(-50%, -50%) scale(1)' : 'translate(-50%, -50%) scale(0)',
                        width: '12px',
                        height: '12px',
                        borderRadius: '50%',
                        background: '#e11d2e',
                        transition: 'transform 0.1s ease-in-out',
                        boxShadow: '0 0 6px rgba(0,0,0,0.5)'
                      }}
                    />
                  </div>

                  {/* Time Tooltip */}
                  {hoverTime !== null && (
                    <div
                      style={{
                        position: 'absolute',
                        left: `${hoverX}px`,
                        bottom: '20px',
                        transform: 'translateX(-50%)',
                        background: 'rgba(15,15,20,0.95)',
                        border: '1px solid rgba(255,255,255,0.08)',
                        borderRadius: '2px',
                        padding: '2px 6px',
                        fontSize: '9px',
                        color: '#ffffff',
                        fontWeight: 'bold',
                        pointerEvents: 'none',
                        whiteSpace: 'nowrap',
                        zIndex: 250
                      }}
                    >
                      {formatTime(hoverTime)}
                    </div>
                  )}
                </div>

                {/* Control Bar Layout */}
                <div
                  style={{
                    width: '100%',
                    display: 'flex',
                    alignItems: 'center',
                    height: '36px'
                  }}
                >
                  {/* Left Controls */}
                  <div style={{ display: 'flex', alignItems: 'center', gap: '14px' }}>
                    {onPrev && (
                      <button
                        onClick={onPrev}
                        disabled={list.indexOf(file) <= 0}
                        title="Previous (Queue)"
                        style={{
                          background: 'transparent',
                          border: 'none',
                          color: list.indexOf(file) <= 0 ? '#4a4a4f' : 'var(--app-fg, #f2f2f0)',
                          cursor: list.indexOf(file) <= 0 ? 'default' : 'pointer',
                          display: 'flex',
                          alignItems: 'center',
                          padding: 0
                        }}
                        onMouseEnter={(e) => {
                          if (list.indexOf(file) > 0) e.currentTarget.style.color = '#e11d2e'
                        }}
                        onMouseLeave={(e) => {
                          if (list.indexOf(file) > 0) e.currentTarget.style.color = 'var(--app-fg, #f2f2f0)'
                        }}
                      >
                        <SkipBack size={18} />
                      </button>
                    )}

                    <button
                      onClick={togglePlay}
                      title={
                        hasEnded
                          ? 'Replay from the beginning (Space)'
                          : isPlaying
                            ? 'Pause (Space)'
                            : 'Play (Space)'
                      }
                      style={{
                        background: 'transparent',
                        border: 'none',
                        color: 'var(--app-fg, #f2f2f0)',
                        cursor: 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        padding: 0
                      }}
                      onMouseEnter={(e) => (e.currentTarget.style.color = '#e11d2e')}
                      onMouseLeave={(e) => (e.currentTarget.style.color = 'var(--app-fg, #f2f2f0)')}
                    >
                      {isPlaying ? <Pause size={18} /> : <Play size={18} />}
                    </button>

                    {onNext && (
                      <button
                        onClick={onNext}
                        disabled={list.indexOf(file) >= list.length - 1}
                        title="Next (Queue)"
                        style={{
                          background: 'transparent',
                          border: 'none',
                          color: list.indexOf(file) >= list.length - 1 ? '#4a4a4f' : 'var(--app-fg, #f2f2f0)',
                          cursor: list.indexOf(file) >= list.length - 1 ? 'default' : 'pointer',
                          display: 'flex',
                          alignItems: 'center',
                          padding: 0
                        }}
                        onMouseEnter={(e) => {
                          if (list.indexOf(file) < list.length - 1) e.currentTarget.style.color = '#e11d2e'
                        }}
                        onMouseLeave={(e) => {
                          if (list.indexOf(file) < list.length - 1) e.currentTarget.style.color = 'var(--app-fg, #f2f2f0)'
                        }}
                      >
                        <SkipForward size={18} />
                      </button>
                    )}

                    <div
                      style={{
                        fontSize: '11px',
                        color: 'var(--app-fg, #f2f2f0)',
                        fontWeight: 500,
                        letterSpacing: '0.5px'
                      }}
                    >
                      {formatTime(currentTime)} <span style={{ color: 'var(--app-fg-dim, #8a8a8f)' }}>/</span> {formatTime(duration)}
                    </div>
                  </div>

                  {/* Spacer */}
                  <div style={{ flex: 1 }} />

                  {/* Right Controls */}
                  <div style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
                    {/* Volume Button + Slide Slider */}
                    <div
                      onMouseEnter={() => setVolumeHovered(true)}
                      onMouseLeave={() => setVolumeHovered(false)}
                      style={{ display: 'flex', alignItems: 'center', gap: '8px' }}
                    >
                      <button
                        onClick={toggleMute}
                        style={{
                          background: 'transparent',
                          border: 'none',
                          color: 'var(--app-fg, #f2f2f0)',
                          cursor: 'pointer',
                          display: 'flex',
                          alignItems: 'center',
                          padding: 0
                        }}
                        onMouseEnter={(e) => (e.currentTarget.style.color = '#e11d2e')}
                        onMouseLeave={(e) => (e.currentTarget.style.color = 'var(--app-fg, #f2f2f0)')}
                      >
                        {isMuted ? <VolumeX size={18} /> : <Volume2 size={18} />}
                      </button>

                      <div
                        style={{
                          width: volumeHovered ? '60px' : '0px',
                          opacity: volumeHovered ? 1 : 0,
                          overflow: 'hidden',
                          transition: 'width 0.2s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.2s cubic-bezier(0.22, 1, 0.36, 1)',
                          display: 'flex',
                          alignItems: 'center'
                        }}
                      >
                        <input
                          type="range"
                          min="0"
                          max="1"
                          step="0.05"
                          value={isMuted ? 0 : volume}
                          onChange={handleVolumeChange}
                          style={{
                            width: '60px',
                            height: '3px',
                            outline: 'none',
                            cursor: 'pointer',
                            accentColor: '#e11d2e',
                            background: 'rgba(255,255,255,0.2)'
                          }}
                        />
                      </div>
                    </div>

                    {/* Speed Selector */}
                    <div style={{ position: 'relative' }}>
                      <button
                        onClick={() => setShowSpeedMenu(!showSpeedMenu)}
                        style={{
                          background: 'transparent',
                          border: 'none',
                          color: 'var(--app-fg, #f2f2f0)',
                          fontSize: '11px',
                          fontWeight: 600,
                          cursor: 'pointer',
                          padding: '4px 8px',
                          borderRadius: '2px',
                          textTransform: 'uppercase'
                        }}
                        onMouseEnter={(e) => (e.currentTarget.style.color = '#e11d2e')}
                        onMouseLeave={(e) => (e.currentTarget.style.color = 'var(--app-fg, #f2f2f0)')}
                      >
                        {playbackSpeed === 1.0 ? 'Normal' : `${playbackSpeed}x`}
                      </button>

                      {showSpeedMenu && (
                        <div
                          style={{
                            position: 'absolute',
                            bottom: '36px',
                            right: '0',
                            background: 'rgba(15, 15, 20, 0.95)',
                            border: '1px solid rgba(255,255,255,0.08)',
                            borderRadius: '4px',
                            padding: '4px 0',
                            minWidth: '100px',
                            zIndex: 300,
                            boxShadow: '0 4px 12px rgba(0,0,0,0.5)',
                            display: 'flex',
                            flexDirection: 'column'
                          }}
                        >
                          {[0.25, 0.5, 0.75, 1.0, 1.25, 1.5, 1.75, 2.0].map((speed) => (
                            <div
                              key={speed}
                              onClick={() => {
                                handleSpeedChange(speed)
                                setShowSpeedMenu(false)
                              }}
                              style={{
                                padding: '6px 12px',
                                cursor: 'pointer',
                                fontSize: '11px',
                                color: playbackSpeed === speed ? '#e11d2e' : 'var(--app-fg, #f2f2f0)',
                                background: playbackSpeed === speed ? 'rgba(225,29,46,0.1)' : 'transparent',
                                fontWeight: playbackSpeed === speed ? 'bold' : 'normal',
                                textAlign: 'center'
                              }}
                              onMouseEnter={(e) => {
                                if (playbackSpeed !== speed) e.currentTarget.style.background = 'rgba(255,255,255,0.05)'
                              }}
                              onMouseLeave={(e) => {
                                if (playbackSpeed !== speed) e.currentTarget.style.background = 'transparent'
                              }}
                            >
                              {speed === 1.0 ? 'Normal' : `${speed}x`}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    {/* Fullscreen Button */}
                    <button
                      onClick={toggleFullscreen}
                      style={{
                        background: 'transparent',
                        border: 'none',
                        color: 'var(--app-fg, #f2f2f0)',
                        cursor: 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        padding: 0
                      }}
                      onMouseEnter={(e) => (e.currentTarget.style.color = '#e11d2e')}
                      onMouseLeave={(e) => (e.currentTarget.style.color = 'var(--app-fg, #f2f2f0)')}
                    >
                      {isFullscreen ? <Minimize2 size={18} /> : <Maximize2 size={18} />}
                    </button>
                  </div>
                </div>
              </div>
              )}
            </>
          ) : (
            /* Starting: the file's own thumbnail as a poster so the frame is
               not a black hole, plus a spinner. No claim about success or
               failure is made here. */
            <div
              style={{
                position: 'relative',
                width: '100%',
                height: '100%',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                background: '#000'
              }}
            >
              {thumbSrc && (
                <img
                  src={thumbSrc}
                  alt=""
                  style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain', opacity: 0.5, filter: 'blur(6px)' }}
                />
              )}
              <div
                aria-label="Loading video"
                role="status"
                style={{
                  position: 'absolute',
                  width: '40px',
                  height: '40px',
                  border: '3px solid rgba(255,255,255,0.12)',
                  borderTop: '3px solid #e11d2e',
                  borderRadius: '50%',
                  animation: 'tileSpin 0.8s linear infinite'
                }}
              />
            </div>
          )}
        </div>
      )}

      {/* Render Document / Pdf */}
      {!isPhoto && !isVideo && isPdf && (
        <div style={{ width: '90%', height: '90%', display: 'flex', background: '#fff', borderRadius: '4px', overflow: 'hidden' }}>
          <embed src={mediaSrc} type="application/pdf" width="100%" height="100%" />
        </div>
      )}

      {isAudio && (
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: '14px',
            padding: '40px',
            maxWidth: '90%'
          }}
          onClick={(e) => e.stopPropagation()}
        >
          {file.thumb && !file.thumb.startsWith('!') && file.thumb !== 'NO_FILE' ? (
            <img
              src={toUrl(file.thumb)}
              alt=""
              style={{
                width: 'min(320px, 50vh)',
                aspectRatio: '1',
                objectFit: 'cover',
                borderRadius: '10px',
                boxShadow: '0 12px 40px rgba(0,0,0,0.5)'
              }}
            />
          ) : (
            <div
              style={{
                width: 'min(320px, 50vh)',
                aspectRatio: '1',
                borderRadius: '10px',
                background: '#14121b',
                color: '#a78bfa',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center'
              }}
            >
              <Music size={96} />
            </div>
          )}
          <div
            style={{
              fontSize: '18px',
              fontWeight: 600,
              color: 'var(--app-fg, #f2f2f5)',
              textAlign: 'center',
              overflowWrap: 'anywhere'
            }}
          >
            {audioTags?.title ?? file.name}
          </div>
          {audioTags && (audioTags.artist || audioTags.album || audioTags.year) && (
            <div
              style={{ fontSize: '13px', color: 'var(--app-fg-dim, #8a8a8f)', textAlign: 'center' }}
            >
              {[audioTags.artist, audioTags.album, audioTags.year].filter(Boolean).join(' \u00b7 ')}
            </div>
          )}
          {audioFailed ? (
            <div
              role="alert"
              style={{
                fontSize: '13px',
                color: 'var(--app-fg-dim, #8a8a8f)',
                textAlign: 'center',
                maxWidth: '420px'
              }}
            >
              DiskFrame cannot play this {file.ext.replace('.', '').toUpperCase()} file. Use Show in
              Folder to open it in another app.
            </div>
          ) : (
            <audio
              key={file.path}
              controls
              autoPlay
              src={mediaSrc}
              aria-label={`Play ${file.name}`}
              onError={() => setAudioFailed(true)}
              style={{ width: 'min(480px, 80vw)' }}
            />
          )}
        </div>
      )}

      {!isPhoto && !isVideo && !isPdf && !isAudio && (
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '16px', padding: '40px' }}>
          <div style={{ fontSize: '72px' }}>📄</div>
          <div style={{ fontSize: '14px', color: 'var(--app-fg-dim, #8a8a8f)' }}>{file.name}</div>
        </div>
      )}
    </div>
  )
}

export default ImageLoader
