#import <AppKit/AppKit.h>
#import <ImageIO/ImageIO.h>
#include <errno.h>
#include <unistd.h>

// 将图像等比放入 sRGB 透明正方形，并编码为 PNG。
static NSData *squarePNG(CGImageRef image, size_t size) {
    CGColorSpaceRef color = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    CGContextRef context = CGBitmapContextCreate(NULL, size, size, 8, size * 4, color,
        kCGImageAlphaPremultipliedLast | kCGBitmapByteOrder32Big);
    CGColorSpaceRelease(color);
    if (!context) return nil;
    double width = CGImageGetWidth(image), height = CGImageGetHeight(image);
    double scale = MIN(size / width, size / height);
    CGRect rect = CGRectMake((size - width * scale) / 2, (size - height * scale) / 2,
        width * scale, height * scale);
    CGContextSetInterpolationQuality(context, kCGInterpolationHigh);
    CGContextDrawImage(context, rect, image);
    CGImageRef square = CGBitmapContextCreateImage(context);
    CGContextRelease(context);
    if (!square) return nil;
    NSMutableData *data = [NSMutableData data];
    CGImageDestinationRef destination = CGImageDestinationCreateWithData(
        (__bridge CFMutableDataRef)data, CFSTR("public.png"), 1, NULL);
    if (!destination) { CGImageRelease(square); return nil; }
    CGImageDestinationAddImage(destination, square, NULL);
    BOOL success = CGImageDestinationFinalize(destination);
    CFRelease(destination);
    CGImageRelease(square);
    return success ? data : nil;
}

// 输出独立字节缓冲区，交由 Rust 使用 libc::free 释放。
static BOOL copyData(NSData *data, unsigned char **output, size_t *length) {
    if (!data.length) return NO;
    *output = malloc(data.length);
    if (!*output) return NO;
    memcpy(*output, data.bytes, data.length);
    *length = data.length;
    return YES;
}

// 有界解码 PNG/JPEG，处理 EXIF 方向，输出规范 PNG 和预览；2 表示尺寸超限。
int dsh_icon_normalize(const unsigned char *bytes, size_t length,
    unsigned char **png, size_t *pngLength, unsigned char **preview, size_t *previewLength) {
    @autoreleasepool {
        NSDictionary *options = @{(__bridge NSString *)kCGImageSourceShouldCache: @NO};
        NSData *input = [NSData dataWithBytesNoCopy:(void *)bytes length:length freeWhenDone:NO];
        CGImageSourceRef source = CGImageSourceCreateWithData((__bridge CFDataRef)input,
            (__bridge CFDictionaryRef)options);
        if (!source) return 1;
        CFStringRef type = CGImageSourceGetType(source);
        BOOL accepted = type && (CFEqual(type, CFSTR("public.png")) || CFEqual(type, CFSTR("public.jpeg")));
        if (!accepted || CGImageSourceGetStatus(source) != kCGImageStatusComplete) {
            CFRelease(source); return 1;
        }
        NSDictionary *properties = CFBridgingRelease(CGImageSourceCopyPropertiesAtIndex(source, 0, NULL));
        double width = [properties[(__bridge NSString *)kCGImagePropertyPixelWidth] doubleValue];
        double height = [properties[(__bridge NSString *)kCGImagePropertyPixelHeight] doubleValue];
        if (width <= 0 || height <= 0) { CFRelease(source); return 1; }
        if (width * height > 40000000) { CFRelease(source); return 2; }
        NSDictionary *thumbnailOptions = @{
            (__bridge NSString *)kCGImageSourceCreateThumbnailFromImageAlways: @YES,
            (__bridge NSString *)kCGImageSourceCreateThumbnailWithTransform: @YES,
            (__bridge NSString *)kCGImageSourceThumbnailMaxPixelSize: @1024,
            (__bridge NSString *)kCGImageSourceShouldCacheImmediately: @YES
        };
        CGImageRef image = CGImageSourceCreateThumbnailAtIndex(source, 0,
            (__bridge CFDictionaryRef)thumbnailOptions);
        CFRelease(source);
        if (!image) return 1;
        NSData *normalized = squarePNG(image, 1024);
        NSData *small = squarePNG(image, 96);
        CGImageRelease(image);
        if (!copyData(normalized, png, pngLength)) return 1;
        if (!copyData(small, preview, previewLength)) {
            free(*png); *png = NULL; *pngLength = 0; return 1;
        }
        return 0;
    }
}

// 主线程应用或清除运行态 Dock 图标，不读取任何插件提供的路径。
int dsh_icon_apply_runtime(const unsigned char *bytes, size_t length) {
    @autoreleasepool {
        if (![NSThread isMainThread]) return 1;
        @try {
            NSImage *image = length ? [[NSImage alloc] initWithData:[NSData dataWithBytes:bytes length:length]] : nil;
            if (length && !image) return 1;
            [NSApplication sharedApplication].applicationIconImage = image;
            return 0;
        } @catch (NSException *exception) { return 1; }
    }
}

// 主线程设置实际运行的 .app 文件图标；2 仅用于明确的写权限错误。
int dsh_icon_apply_installed(const unsigned char *bytes, size_t length, const char *path) {
    @autoreleasepool {
        if (![NSThread isMainThread]) return 1;
        if (access(path, W_OK) != 0 && (errno == EACCES || errno == EROFS)) return 2;
        @try {
            NSImage *image = length ? [[NSImage alloc] initWithData:[NSData dataWithBytes:bytes length:length]] : nil;
            if (length && !image) return 1;
            NSString *target = [[NSString alloc] initWithUTF8String:path];
            return [[NSWorkspace sharedWorkspace] setIcon:image forFile:target options:0] ? 0 : 1;
        } @catch (NSException *exception) { return 1; }
    }
}
