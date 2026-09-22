#import <AppKit/AppKit.h>

// 把 API 读取到的图标保存为 PNG，供验证结果比对。
static BOOL savePNG(NSImage *image, NSString *path) {
    if (!image) return NO;
    NSBitmapImageRep *rep = [[NSBitmapImageRep alloc] initWithBitmapDataPlanes:NULL pixelsWide:512 pixelsHigh:512 bitsPerSample:8 samplesPerPixel:4 hasAlpha:YES isPlanar:NO colorSpaceName:NSDeviceRGBColorSpace bytesPerRow:0 bitsPerPixel:0];
    [NSGraphicsContext saveGraphicsState];
    [NSGraphicsContext setCurrentContext:[NSGraphicsContext graphicsContextWithBitmapImageRep:rep]];
    [image drawInRect:NSMakeRect(0,0,512,512) fromRect:NSZeroRect operation:NSCompositingOperationCopy fraction:1];
    [NSGraphicsContext restoreGraphicsState];
    return [[rep representationUsingType:NSBitmapImageFileTypePNG properties:@{}] writeToFile:path atomically:YES];
}

// 仅对验证应用自身设置和恢复图标；不接触正式安装的应用。
@interface IconValidationDelegate : NSObject <NSApplicationDelegate>
@property(strong) NSWindow *window;
@property(strong) NSTextField *status;
@property(copy) NSString *outputDirectory;
@end

@implementation IconValidationDelegate
// 记录每一步 API 返回值及文件、运行时图标截图。
- (void)record:(NSString *)action result:(BOOL)result {
    NSString *bundlePath = NSBundle.mainBundle.bundlePath;
    NSString *filePNG = [self.outputDirectory stringByAppendingPathComponent:[NSString stringWithFormat:@"self-%@-file.png", action]];
    NSString *runtimePNG = [self.outputDirectory stringByAppendingPathComponent:[NSString stringWithFormat:@"self-%@-runtime.png", action]];
    BOOL fileSaved = savePNG([NSWorkspace.sharedWorkspace iconForFile:bundlePath], filePNG);
    BOOL runtimeSaved = savePNG(NSApp.applicationIconImage, runtimePNG);
    NSDictionary *event = @{@"action":action, @"success":@(result), @"bundle":bundlePath, @"pid":@(NSProcessInfo.processInfo.processIdentifier), @"date":NSDate.date.description, @"fileIconSaved":@(fileSaved), @"runtimeIconSaved":@(runtimeSaved)};
    NSData *data = [NSJSONSerialization dataWithJSONObject:event options:NSJSONWritingSortedKeys error:nil];
    NSString *logPath = [self.outputDirectory stringByAppendingPathComponent:@"native-app-events.jsonl"];
    if (![NSFileManager.defaultManager fileExistsAtPath:logPath]) [NSData.data writeToFile:logPath atomically:YES];
    NSFileHandle *handle = [NSFileHandle fileHandleForWritingAtPath:logPath];
    [handle seekToEndOfFile];
    [handle writeData:data];
    [handle writeData:[@"\n" dataUsingEncoding:NSUTF8StringEncoding]];
    [handle closeFile];
    self.status.stringValue = [NSString stringWithFormat:@"%@ : %@", action, result ? @"成功" : @"失败"];
}
// 从本应用资源读取测试图片，并设置当前应用包及运行中的 Dock 图标。
- (void)setCustomIcon:(id)sender {
    NSImage *icon = [[NSImage alloc] initWithContentsOfFile:[NSBundle.mainBundle pathForResource:@"custom-icon" ofType:@"png"]];
    BOOL ok = icon && [NSWorkspace.sharedWorkspace setIcon:icon forFile:NSBundle.mainBundle.bundlePath options:0];
    if (ok) NSApp.applicationIconImage = icon;
    [self record:@"set" result:ok];
}
// 移除当前应用包的自定义图标，并恢复运行中的默认图标。
- (void)resetIcon:(id)sender {
    BOOL ok = [NSWorkspace.sharedWorkspace setIcon:nil forFile:NSBundle.mainBundle.bundlePath options:0];
    if (ok) NSApp.applicationIconImage = nil;
    [self record:@"reset" result:ok];
}
// 创建最小交互窗口，使调用发生在正常启动的签名 Cocoa 应用内部。
- (void)applicationDidFinishLaunching:(NSNotification *)notification {
    self.outputDirectory = [NSBundle.mainBundle.bundlePath stringByDeletingLastPathComponent];
    [NSApp setActivationPolicy:NSApplicationActivationPolicyRegular];
    NSMenu *menu = [[NSMenu alloc] init];
    NSMenuItem *rootItem = [[NSMenuItem alloc] init];
    [menu addItem:rootItem];
    NSMenu *appMenu = [[NSMenu alloc] init];
    [appMenu addItemWithTitle:@"退出验证应用" action:@selector(terminate:) keyEquivalent:@"q"];
    rootItem.submenu = appMenu;
    NSApp.mainMenu = menu;
    self.window = [[NSWindow alloc] initWithContentRect:NSMakeRect(0,0,580,230) styleMask:NSWindowStyleMaskTitled|NSWindowStyleMaskClosable backing:NSBackingStoreBuffered defer:NO];
    self.window.title = @"DSH Icon Validation (temporary)";
    self.window.releasedWhenClosed = NO;
    NSTextField *description = [NSTextField wrappingLabelWithString:@"验证应用自身调用 NSWorkspace.setIcon。所有变更仅发生在临时目录。"];
    description.frame = NSMakeRect(24,160,530,45);
    [self.window.contentView addSubview:description];
    NSButton *set = [NSButton buttonWithTitle:@"设置自身图标" target:self action:@selector(setCustomIcon:)];
    set.frame = NSMakeRect(24,100,240,40);
    [self.window.contentView addSubview:set];
    NSButton *reset = [NSButton buttonWithTitle:@"恢复自身默认图标" target:self action:@selector(resetIcon:)];
    reset.frame = NSMakeRect(300,100,250,40);
    [self.window.contentView addSubview:reset];
    self.status = [NSTextField labelWithString:@"待验证"];
    self.status.frame = NSMakeRect(24,35,530,40);
    [self.window.contentView addSubview:self.status];
    [self.window center];
    [self.window makeKeyAndOrderFront:nil];
    [NSApp activateIgnoringOtherApps:YES];
    [self record:@"launch" result:YES];
}
// 关闭临时窗口时结束进程，避免遗留测试应用。
- (BOOL)applicationShouldTerminateAfterLastWindowClosed:(NSApplication *)sender { return YES; }
@end

// 启动具有正常应用身份的最小 AppKit 验证进程。
int main(int argc, char **argv) {
    @autoreleasepool {
        NSApplication *app = NSApplication.sharedApplication;
        IconValidationDelegate *delegate = [[IconValidationDelegate alloc] init];
        app.delegate = delegate;
        [app run];
    }
    return 0;
}
