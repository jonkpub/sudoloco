// LocalAuthentication owns the secure prompt. No command line, notification
// database, file, Unix socket or agent can supply the success callback.
#import <LocalAuthentication/LocalAuthentication.h>

void *sl_touch_begin(const char *reason, void *state, void (*reply)(void *, bool)) {
    @autoreleasepool {
        LAContext *context = [LAContext new];
        context.localizedFallbackTitle = @"";
        context.touchIDAuthenticationAllowableReuseDuration = 0;
        LAPolicy policy = LAPolicyDeviceOwnerAuthenticationWithBiometrics;
        if (![context canEvaluatePolicy:policy error:NULL] || context.biometryType != LABiometryTypeTouchID)
            return NULL;
        NSString *message = [NSString stringWithUTF8String:reason];
        [context evaluatePolicy:policy localizedReason:message reply:^(BOOL ok, NSError *error) {
            reply(state, ok && error == nil);
        }];
        return (__bridge_retained void *)context;
    }
}

void sl_touch_cancel(void *handle) {
    @autoreleasepool {
        LAContext *context = (__bridge_transfer LAContext *)handle;
        [context invalidate];
    }
}