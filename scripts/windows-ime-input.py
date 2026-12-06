"""Windows OS-key input helper for installed application IME verification."""
import ctypes,json,sys,time
from ctypes import wintypes

user32=ctypes.windll.user32
kernel32=ctypes.windll.kernel32
KEYEVENTF_KEYUP=2
VK_MENU=0x12;VK_SHIFT=0x10;VK_CONTROL=0x11;VK_RETURN=0x0D;VK_OEM_3=0xC0
KEYS={'alt':VK_MENU,'shift':VK_SHIFT,'ctrl':VK_CONTROL,'enter':VK_RETURN,'`':VK_OEM_3,'escape':0x1B}

def enum_windows_for_pid(pid):
    result=[]
    prototype=ctypes.WINFUNCTYPE(wintypes.BOOL,wintypes.HWND,wintypes.LPARAM)
    def callback(hwnd,lparam):
        if user32.IsWindowVisible(hwnd) and user32.GetWindowTextLengthW(hwnd)>0:
            owner=wintypes.DWORD()
            user32.GetWindowThreadProcessId(hwnd,ctypes.byref(owner))
            if owner.value==pid:result.append(hwnd)
        return True
    user32.EnumWindows(prototype(callback),0)
    return result

def choose_window(pid):
    windows=enum_windows_for_pid(pid)
    if not windows:raise RuntimeError('No visible owned top-level window exists for pid '+str(pid))
    return windows[0]

def foreground(hwnd):
    if user32.GetForegroundWindow()==hwnd:return
    foreground_thread=user32.GetWindowThreadProcessId(user32.GetForegroundWindow(),None)
    target_thread=user32.GetWindowThreadProcessId(hwnd,None)
    current_thread=kernel32.GetCurrentThreadId()
    attached=[]
    for other in {foreground_thread,target_thread}:
        if other and other!=current_thread:attached.append((other,bool(user32.AttachThreadInput(current_thread,other,True))))
    try:
        user32.ShowWindow(hwnd,9)
        user32.BringWindowToTop(hwnd)
        user32.SetForegroundWindow(hwnd)
    finally:
        for other,state in attached:
            if state:user32.AttachThreadInput(current_thread,other,False)
    time.sleep(.25)
    if user32.GetForegroundWindow()!=hwnd:raise RuntimeError('The owned installed window did not become foreground.')

def press(vk):
    user32.keybd_event(vk,0,0,0);time.sleep(.025)
    user32.keybd_event(vk,0,KEYEVENTF_KEYUP,0);time.sleep(.045)

def hotkey(keys):
    codes=[]
    for key in keys:
        if key not in KEYS:raise RuntimeError('Unsupported key '+key)
        codes.append(KEYS[key])
    for vk in codes:user32.keybd_event(vk,0,0,0);time.sleep(.025)
    for vk in reversed(codes):user32.keybd_event(vk,0,KEYEVENTF_KEYUP,0);time.sleep(.025)
    time.sleep(.25)

def type_ascii(text):
    for char in text:
        if not ('a'<=char<='z' or 'A'<=char<='Z' or '0'<=char<='9' or char==' '):raise RuntimeError('Only ASCII alphanumeric IME input is supported.')
        press(ord(char.upper()) if char!=' ' else 0x20)

def layout(hwnd):
    thread=user32.GetWindowThreadProcessId(hwnd,None)
    return hex(user32.GetKeyboardLayout(thread)&0xffffffff)

def main():
    pid=int(sys.argv[1]);actions=json.loads(sys.argv[2])
    hwnd=choose_window(pid);out={'pid':pid,'window':hwnd,'initialLayout':layout(hwnd),'actions':[]}
    foreground(hwnd)
    for action in actions:
        kind=action['type']
        if kind=='layout':value=layout(hwnd)
        elif kind=='hotkey':hotkey(action['keys']);value='sent'
        elif kind=='key':press(KEYS[action['key']]);value='sent'
        elif kind=='text':type_ascii(action['text']);value='sent'
        elif kind=='sleep':time.sleep(float(action['seconds']));value='slept'
        else:raise RuntimeError('Unsupported action '+kind)
        out['actions'].append({'type':kind,'value':value,'layout':layout(hwnd)})
    out['finalLayout']=layout(hwnd)
    print(json.dumps(out,separators=(',',':')))
if __name__=='__main__':main()
