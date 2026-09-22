#import <AppKit/AppKit.h>

// 将 NSImage 渲染为固定尺寸 PNG，保存系统实际返回的图标。
static BOOL savePNG(NSImage *image, NSString *path) {
    NSBitmapImageRep *rep = [[NSBitmapImageRep alloc] initWithBitmapDataPlanes:NULL pixelsWide:512 pixelsHigh:512 bitsPerSample:8 samplesPerPixel:4 hasAlpha:YES isPlanar:NO colorSpaceName:NSDeviceRGBColorSpace bytesPerRow:0 bitsPerPixel:0];
    [NSGraphicsContext saveGraphicsState];
    [NSGraphicsContext setCurrentContext:[NSGraphicsContext graphicsContextWithBitmapImageRep:rep]];
    [image drawInRect:NSMakeRect(0,0,512,512) fromRect:NSZeroRect operation:NSCompositingOperationCopy fraction:1];
    [NSGraphicsContext restoreGraphicsState];
    NSData *data = [rep representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
    return [data writeToFile:path atomically:YES];
}

// 在临时目录生成容易识别的测试图，不读取用户图片。
static NSImage *testIcon(void) {
    return [NSImage imageWithSize:NSMakeSize(512,512) flipped:NO drawingHandler:^BOOL(NSRect rect) {
        [[NSColor colorWithSRGBRed:0.95 green:0.30 blue:0.08 alpha:1] setFill];
        [[NSBezierPath bezierPathWithRoundedRect:NSInsetRect(rect,28,28) xRadius:100 yRadius:100] fill];
        NSDictionary *attrs=@{NSFontAttributeName:[NSFont boldSystemFontOfSize:210],NSForegroundColorAttributeName:NSColor.whiteColor};
        [@"DI" drawAtPoint:NSMakePoint(128,128) withAttributes:attrs];
        return YES;
    }];
}

// 仅操作参数指定的应用副本，分别测试设置、读取、恢复默认图标。
int main(int argc,char **argv) {
    @autoreleasepool {
        if (argc<3) return 2;
        NSString *mode=[NSString stringWithUTF8String:argv[1]];
        NSString *target=[NSString stringWithUTF8String:argv[2]];
        if ([mode isEqualToString:@"generate"]) {
            printf("generated=%s\n",savePNG(testIcon(),target)?"true":"false");
            return 0;
        }
        if ([mode isEqualToString:@"set"]) {
            if (argc<4) return 2;
            NSImage *icon=[[NSImage alloc] initWithContentsOfFile:[NSString stringWithUTF8String:argv[3]]];
            if (!icon) return 3;
            BOOL ok=[[NSWorkspace sharedWorkspace] setIcon:icon forFile:target options:0];
            printf("setIcon=%s\n",ok?"true":"false");
            return ok?0:1;
        }
        if ([mode isEqualToString:@"reset"]) {
            BOOL ok=[[NSWorkspace sharedWorkspace] setIcon:nil forFile:target options:0];
            printf("resetIcon=%s\n",ok?"true":"false");
            return ok?0:1;
        }
        if ([mode isEqualToString:@"running"]) {
            if (argc<4) return 2;
            for (NSRunningApplication *app in [[NSWorkspace sharedWorkspace] runningApplications]) {
                if ([app.bundleURL.path isEqualToString:target]) {
                    BOOL ok=savePNG(app.icon,[NSString stringWithUTF8String:argv[3]]);
                    printf("pid=%d finishedLaunching=%s runningIcon=%s\n",app.processIdentifier,app.finishedLaunching?"true":"false",ok?"true":"false");
                    return ok?0:1;
                }
            }
            fprintf(stderr,"Exact application path is not running\n");
            return 4;
        }
        if ([mode isEqualToString:@"read"]) {
            if (argc<4) return 2;
            NSImage *icon=[[NSWorkspace sharedWorkspace] iconForFile:target];
            BOOL ok=savePNG(icon,[NSString stringWithUTF8String:argv[3]]);
            printf("readIcon=%s\n",ok?"true":"false");
            return ok?0:1;
        }
        return 2;
    }
}
