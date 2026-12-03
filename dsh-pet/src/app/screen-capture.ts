/**
 * 抓屏：用 Electron 主进程的 desktopCapturer 抓光标所在的那块屏幕，压到长边上限后交给模型。
 *
 * 只在 Electron 主进程可用；CLI 与测试都不引用本模块（它们没有屏幕）。
 * 必须始终成立：画面只在内存里变成 base64，绝不落盘、也不写日志正文。
 * @module dsh-pet/src/app/screen-capture
 */
import { createRequire } from 'node:module';
import { type CapturedFrame, type CaptureScreen } from '../standalone/watch/types.ts';

/** JPEG 质量：屏幕截图看的是「在做什么」，80 足够且体积小一个量级。 */
const JPEG_QUALITY = 80;

/** NativeImage 的最小形状（Electron 运行时提供，不是本包依赖）。 */
interface NativeImageLike {
  getSize(): { width: number; height: number };
  resize(options: { width?: number; height?: number; quality?: 'good' | 'better' | 'best' }): NativeImageLike;
  toJPEG(quality: number): Buffer;
}

/** 一块屏幕的采集源。 */
interface SourceLike {
  readonly display_id: string;
  readonly thumbnail: NativeImageLike;
}

/** 显示器的形状（只用到这里读的几项）。 */
interface DisplayLike {
  readonly id: number;
  readonly size: { width: number; height: number };
  readonly scaleFactor: number;
}

/** Electron 里实际用到的三块能力。 */
interface ElectronScreen {
  getCursorScreenPoint(): { x: number; y: number };
  getDisplayNearestPoint(point: { x: number; y: number }): DisplayLike;
}

interface ElectronCapture {
  screen: ElectronScreen;
  desktopCapturer: {
    getSources(options: {
      types: ['screen'];
      thumbnailSize: { width: number; height: number };
      fetchWindowIcons: boolean;
    }): Promise<SourceLike[]>;
  };
}

/**
 * 按长边上限等比缩放一个盒子。
 *
 * desktopCapturer 按给出的尺寸缩放缩略图，尺寸与物理分辨率不同比就会拉伸，
 * 所以这里先算好保持原比例的盒子交给它，像素形状才不会变形。
 */
function fitBox(size: { width: number; height: number }, maxSide: number): { width: number; height: number } {
  const longest = Math.max(size.width, size.height);
  if (longest <= 0) return { width: maxSide, height: maxSide };
  const scale = Math.min(1, maxSide / longest);
  return { width: Math.max(1, Math.round(size.width * scale)), height: Math.max(1, Math.round(size.height * scale)) };
}

/**
 * 创建抓屏函数。
 *
 * 懒解析 `electron`：本模块在 app 启动早期就被 import，而 `screen` 在 ready 之前不可用；
 * 每次调用再取，Node 的 require 缓存会保证它只解析一次。
 *
 * @returns 抓一帧屏幕；没有任何可采集的屏幕时返回 undefined。
 */
export function createElectronScreenCapture(): CaptureScreen {
  return async (maxSide: number): Promise<CapturedFrame | undefined> => {
    const { screen, desktopCapturer } = createRequire(import.meta.url)('electron') as ElectronCapture;
    // 光标在哪块屏幕就看哪块：主人的注意力就在那里，多屏全抓既贵又抓不准
    const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const box = fitBox(
      {
        width: display.size.width * display.scaleFactor,
        height: display.size.height * display.scaleFactor,
      },
      maxSide,
    );
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: box,
      fetchWindowIcons: false,
    });
    const source = sources.find((item) => String(item.display_id) === String(display.id)) ?? sources[0];
    if (source === undefined) return undefined;
    let image = source.thumbnail;
    const size = image.getSize();
    if (size.width <= 0 || size.height <= 0) return undefined;
    // 有些平台按物理像素给图，长边可能超过上限：再收一次，保证发出去的就是配置里那个尺寸
    const longest = Math.max(size.width, size.height);
    if (longest > maxSide) {
      image = image.resize({ width: Math.max(1, Math.round((size.width * maxSide) / longest)), quality: 'good' });
    }
    const final = image.getSize();
    return {
      mediaType: 'image/jpeg',
      data: image.toJPEG(JPEG_QUALITY).toString('base64'),
      width: final.width,
      height: final.height,
    };
  };
}
