// Compilado com o .NET Framework do Windows. Uma operação por processo, somente por pipes.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;
using Microsoft.Win32.SafeHandles;

internal static class LocalDatabases
{
    const int MaxRequest = 32768, MaxReply = 2097152;
    static readonly UTF8Encoding Utf8 = new UTF8Encoding(false, true);
    internal sealed class Limit : Exception {}
    internal sealed class Entry
    {
        public string name, kind;
        public Entry(string value, string type) { name = value; kind = type; }
    }

    static void Main()
    {
        string reply;
        try
        {
            if (!LocalConsole.Allowed()) reply = "{\"error\":\"unavailable\"}";
            else
            {
                var request = new char[MaxRequest + 1];
                using (var input = new StreamReader(Console.OpenStandardInput(), Utf8, false))
                {
                    int count = input.ReadBlock(request, 0, request.Length);
                    var json = new string(request, 0, count);
                    if (count > MaxRequest || Utf8.GetByteCount(json) > MaxRequest) throw new Limit();
                    reply = Dispatch(json);
                }
                if (!LocalConsole.Allowed()) reply = "{\"error\":\"unavailable\"}";
            }
        }
        catch (Limit) { reply = "{\"error\":\"limit\"}"; }
        catch (Exception) { reply = "{\"error\":\"denied\"}"; }
        byte[] output = Utf8.GetBytes(reply);
        Console.OpenStandardOutput().Write(output, 0, output.Length);
    }

    internal static string Dispatch(string input)
    {
        var json = new JavaScriptSerializer { RecursionLimit = 4, MaxJsonLength = MaxReply * 2 };
        var request = json.DeserializeObject(input) as Dictionary<string, object>;
        if (request == null || request.Count != 2) throw new UnauthorizedAccessException();
        var op = request["op"] as string;
        var parts = ((object[])request["parts"]).Cast<string>().ToArray();
        string reply;
        if (op == "check" && parts.Length == 0) reply = "{\"entries\":[]}";
        else if (op == "list" && parts.Length == 0) reply = json.Serialize(new { entries = Drives() });
        else if (op == "list" || op == "pick")
        {
            string path = ValidatePath(parts, op == "pick");
            var directories = new Stack<SafeFileHandle>();
            string device = WindowsFiles.Device(parts[0]);
            try
            {
                // Cada componente é aberto a partir do handle validado anterior. Não
                // resolvemos o caminho do usuário uma segunda vez para enumerar.
                directories.Push(WindowsFiles.Root(device));
                for (int i = 1; i < parts.Length; ++i)
                    directories.Push(WindowsFiles.Child(directories.Peek(), parts[i], op == "pick" && i == parts.Length - 1));
                reply = op == "list" ? json.Serialize(new { entries = List(directories.Peek()) }) : json.Serialize(new { path });
                if (WindowsFiles.Device(parts[0]) != device) throw new UnauthorizedAccessException();
            }
            finally { foreach (var handle in directories) handle.Dispose(); }
        }
        else throw new UnauthorizedAccessException();
        if (Utf8.GetByteCount(reply) > MaxReply) throw new Limit();
        return reply;
    }

    static IEnumerable<Entry> Drives()
    {
        for (char letter = 'A'; letter <= 'Z'; letter++)
        {
            string drive = letter + ":";
            try { using (WindowsFiles.Root(WindowsFiles.Device(drive))) {} }
            catch (UnauthorizedAccessException) { continue; }
            yield return new Entry(drive, "drive");
        }
    }

    static readonly Regex InvalidName = new Regex(
        @"[\x00-\x1f\x7f""*/:<>?\\|]|[. ]\z|\A(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$) *(?:\.|\z)",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
    static readonly Regex Database = new Regex(@"\.(?:fdb|gdb|ib)\z", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);

    static bool SafeName(string name)
    {
        return !String.IsNullOrEmpty(name) && name.Length <= 255 && !InvalidName.IsMatch(name);
    }

    internal static string ValidatePath(string[] parts, bool pick)
    {
        if (parts.Length > 128) throw new Limit();
        if (parts.Length == 0 || !Regex.IsMatch(parts[0], @"\A[A-Z]:\z") ||
            parts.Skip(1).Any(name => !SafeName(name)) || (pick && (parts.Length < 2 || !Database.IsMatch(parts.Last()))))
            throw new UnauthorizedAccessException();
        var path = String.Join("\\", parts);
        if (path.Length > 4096) throw new Limit();
        return path;
    }

    static List<Entry> List(SafeFileHandle folder)
    {
        var entries = new List<Entry>();
        int examined = 0;
        foreach (var entry in WindowsFiles.Names(folder))
        {
            if (++examined > 10000) throw new Limit();
            if (entry == null) continue;
            bool file = entry.kind == "file";
            if (!SafeName(entry.name) || (file && !Database.IsMatch(entry.name))) continue;
            try { using (WindowsFiles.Child(folder, entry.name, file)) {} }
            catch (UnauthorizedAccessException) { continue; }
            if (entries.Count >= 2000) throw new Limit();
            entries.Add(entry);
        }
        return entries.OrderBy(e => e.kind == "file").ThenBy(e => e.name, StringComparer.OrdinalIgnoreCase).ToList();
    }
}

internal static class LocalConsole
{
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct OsVersion
    {
        public int Size, Major, Minor, Build, Platform;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string Version;
        public ushort ServiceMajor, ServiceMinor, Suite;
        public byte ProductType, Reserved;
    }
    [DllImport("ntdll.dll")] static extern int RtlGetVersion(ref OsVersion version);
    [DllImport("kernel32.dll")] static extern uint WTSGetActiveConsoleSessionId();
    [DllImport("wtsapi32.dll")] static extern bool WTSQuerySessionInformationW(IntPtr server, int id, int info, out IntPtr data, out int bytes);
    [DllImport("wtsapi32.dll")] static extern void WTSFreeMemory(IntPtr data);
    [DllImport("user32.dll")] static extern int GetSystemMetrics(int index);
    [DllImport("advapi32.dll")] static extern bool GetTokenInformation(IntPtr token, int kind, out int value, int size, out int bytes);

    static bool Clear(IntPtr token, int kind)
    {
        int value, bytes;
        return GetTokenInformation(token, kind, out value, sizeof(int), out bytes) && bytes == sizeof(int) && value == 0;
    }

    internal static bool Allowed()
    {
        const int TokenElevation = 20, TokenIsAppContainer = 29, WtsClientProtocolType = 16;
        const int RemoteSession = 0x1000, RemoteControl = 0x2001;
        var version = new OsVersion { Size = Marshal.SizeOf(typeof(OsVersion)) };
        int session = Process.GetCurrentProcess().SessionId;
        if (RtlGetVersion(ref version) != 0 || version.Major < 10 || version.ProductType != 1 ||
            !Environment.UserInteractive || session <= 0 || session != WTSGetActiveConsoleSessionId() ||
            GetSystemMetrics(RemoteSession) != 0 || GetSystemMetrics(RemoteControl) != 0) return false;
        using (var identity = WindowsIdentity.GetCurrent())
        {
            if (identity.IsAnonymous || identity.IsSystem || identity.IsGuest ||
                !Clear(identity.Token, TokenElevation) || !Clear(identity.Token, TokenIsAppContainer)) return false;
        }
        IntPtr protocol;
        int length;
        if (!WTSQuerySessionInformationW(IntPtr.Zero, session, WtsClientProtocolType, out protocol, out length)) return false;
        try { return length == sizeof(short) && Marshal.ReadInt16(protocol) == 0; }
        finally { WTSFreeMemory(protocol); }
    }
}

internal static class WindowsFiles
{
    const uint Directory = 0x10, Reparse = 0x400, Offline = 0x1000, RecallOnOpen = 0x40000, RecallOnDataAccess = 0x400000;
    const uint Skip = Reparse | Offline | RecallOnOpen | RecallOnDataAccess;

    [StructLayout(LayoutKind.Sequential)]
    struct UnicodeString { public ushort Length, Max; public IntPtr Buffer; }
    [StructLayout(LayoutKind.Sequential)]
    struct ObjectAttributes { public int Length; public IntPtr Root, Name; public uint Attributes; public IntPtr Security, QoS; }
    [StructLayout(LayoutKind.Sequential)]
    struct IoStatus { public IntPtr Status, Information; }
    [StructLayout(LayoutKind.Sequential)]
    struct FileInfo
    {
        public uint Attributes;
        public System.Runtime.InteropServices.ComTypes.FILETIME Creation, Access, Write;
        public uint Volume, SizeHigh, SizeLow, Links, IndexHigh, IndexLow;
    }
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern uint QueryDosDevice(string drive, StringBuilder name, int size);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern uint GetDriveType(string path);
    [DllImport("ntdll.dll")] static extern int NtOpenFile(out SafeFileHandle handle, uint access, ref ObjectAttributes attributes, out IoStatus status, uint share, uint options);
    [DllImport("kernel32.dll")] static extern bool GetFileInformationByHandle(SafeFileHandle handle, out FileInfo info);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern uint GetFinalPathNameByHandle(SafeFileHandle handle, StringBuilder path, int size, uint flags);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool GetFileInformationByHandleEx(SafeFileHandle handle, int kind, IntPtr buffer, int size);

    internal static bool LocalVolume(string name)
    {
        return Regex.IsMatch(name, @"\A\\Device\\HarddiskVolume[0-9]+\z");
    }

    internal static string Device(string drive)
    {
        var buffer = new StringBuilder(1024);
        if (QueryDosDevice(drive, buffer, buffer.Capacity) == 0) throw new UnauthorizedAccessException();
        var device = buffer.ToString();
        // Rejeite SUBST, redirecionadores de rede e outros namespaces antes de
        // consultar o tipo da unidade. O nome físico não passa pelo mapeamento DOS.
        if (!LocalVolume(device) || GetDriveType(@"\\?\GLOBALROOT" + device + "\\") != 3)
            throw new UnauthorizedAccessException();
        return device;
    }

    internal static SafeFileHandle Root(string device) { return Child(null, device + "\\", false); }

    // Um nome curto 8.3 pode aparentar outra extensão. Compare o nome longo antes
    // de permitir a seleção, sem pedir acesso ao conteúdo do arquivo.
    static bool ActualFileName(SafeFileHandle handle, string name)
    {
        const uint VolumeNameNt = 2;
        var path = new StringBuilder(4608);
        uint size = GetFinalPathNameByHandle(handle, path, path.Capacity, VolumeNameNt);
        return size > 0 && size < path.Capacity && path.ToString().EndsWith("\\" + name, StringComparison.OrdinalIgnoreCase);
    }

    internal static SafeFileHandle Child(SafeFileHandle parent, string name, bool file)
    {
        const uint CaseInsensitive = 0x40, DontReparse = 0x1000, Synchronize = 0x100000;
        const uint ListDirectory = 1, ReadAttributes = 0x80, ShareRead = 1, ShareWrite = 2;
        const uint DirectoryOnly = 1, NonDirectory = 0x40, OpenReparsePoint = 0x200000, SynchronousIo = 0x20;
        var text = new UnicodeString { Length = checked((ushort)(name.Length * 2)), Max = checked((ushort)(name.Length * 2)), Buffer = Marshal.StringToHGlobalUni(name) };
        var attrs = new ObjectAttributes {
            Length = Marshal.SizeOf(typeof(ObjectAttributes)), Root = parent == null ? IntPtr.Zero : parent.DangerousGetHandle(),
            Name = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(UnicodeString))), Attributes = CaseInsensitive | DontReparse
        };
        try
        {
            Marshal.StructureToPtr(text, attrs.Name, false);
            IoStatus io;
            SafeFileHandle handle;
            // Nunca peça FILE_READ_DATA para arquivos, nem permita que um componente
            // intermediário seja renomeado enquanto navegamos por seus descendentes.
            int status = NtOpenFile(out handle, Synchronize | ReadAttributes | (file ? 0u : ListDirectory), ref attrs, out io,
                file ? ShareRead | ShareWrite : ShareRead, OpenReparsePoint | SynchronousIo | (file ? NonDirectory : DirectoryOnly));
            if (status != 0) throw new UnauthorizedAccessException();
            FileInfo info;
            if (!GetFileInformationByHandle(handle, out info) || (info.Attributes & Skip) != 0 ||
                ((info.Attributes & Directory) == 0) != file || (file && (info.Links != 1 || !ActualFileName(handle, name))))
            {
                handle.Dispose();
                throw new UnauthorizedAccessException();
            }
            return handle;
        }
        finally
        {
            GC.KeepAlive(parent);
            Marshal.FreeHGlobal(attrs.Name);
            Marshal.FreeHGlobal(text.Buffer);
        }
    }

    internal static IEnumerable<LocalDatabases.Entry> Names(SafeFileHandle folder)
    {
        // FILE_FULL_DIR_INFO do SDK Win32: NextEntryOffset=0, FileAttributes=56,
        // FileNameLength=60, EaSize=64, FileName=68. Enumeração pelo handle, sem
        // reabrir uma string de caminho após as verificações acima.
        const int Size = 65536, FileFullDirectoryInfo = 14, NameOffset = 68, NoMoreFiles = 18;
        IntPtr buffer = Marshal.AllocHGlobal(Size);
        try
        {
            while (GetFileInformationByHandleEx(folder, FileFullDirectoryInfo, buffer, Size))
            {
                int offset = 0;
                while (true)
                {
                    if (offset < 0 || offset > Size - NameOffset) throw new UnauthorizedAccessException();
                    IntPtr row = IntPtr.Add(buffer, offset);
                    int next = Marshal.ReadInt32(row), bytes = Marshal.ReadInt32(row, 60);
                    uint flags = unchecked((uint)Marshal.ReadInt32(row, 56));
                    if (bytes <= 0 || bytes > 510 || bytes % 2 != 0 || offset + NameOffset + bytes > Size) throw new UnauthorizedAccessException();
                    // Itens ignorados também contam para o limite da operação.
                    yield return (flags & Skip) != 0 ? null :
                        new LocalDatabases.Entry(Marshal.PtrToStringUni(IntPtr.Add(row, NameOffset), bytes / sizeof(char)), (flags & Directory) != 0 ? "folder" : "file");
                    if (next == 0) break;
                    if (next < NameOffset + bytes || next > Size - offset) throw new UnauthorizedAccessException();
                    offset += next;
                }
            }
            if (Marshal.GetLastWin32Error() != NoMoreFiles) throw new UnauthorizedAccessException();
        }
        finally { Marshal.FreeHGlobal(buffer); }
    }
}
