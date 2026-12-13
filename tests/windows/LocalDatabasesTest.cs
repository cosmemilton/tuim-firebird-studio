using System;
using System.IO;
using System.Linq;
using System.Web.Script.Serialization;

// As matrizes são sempre montadas a partir da pasta vazia e exclusiva do teste.
// Nunca chamamos list na raiz de uma unidade ou fora da árvore de teste.
internal static class LocalDatabasesTest
{
    static int checkedCases;
    static void Check(bool pass)
    {
        if (!pass) throw new Exception("Falha no caso sintético " + (checkedCases + 1));
        checkedCases++;
    }

    static void Refused(Action test)
    {
        try { test(); }
        catch (UnauthorizedAccessException) { Check(true); return; }
        Check(false);
    }

    static readonly JavaScriptSerializer Json = new JavaScriptSerializer();
    static string Dispatch(string op, string[] parts)
    {
        return LocalDatabases.Dispatch(Json.Serialize(new { op, parts }));
    }

    static void Main(string[] args)
    {
        try { Run(args); Console.WriteLine("OK: " + checkedCases + " verificações nativas, somente pasta sintética."); }
        catch (Exception e) {
            Console.WriteLine("Falha no caso " + (checkedCases + 1) + " (" + e.GetType().Name + ").");
            Environment.ExitCode = 1;
        }
    }

    static void Run(string[] args)
    {
        Check(Dispatch("check", new string[0]) == "{\"entries\":[]}");
        foreach (var name in new [] { "..", ".", "Pasta.", "Pasta ", "nul.fdb", "LPT9", @"a\b", "a/b", "c:", "A:stream", "?", "*", "p|q" })
            Refused(() => LocalDatabases.ValidatePath(new [] { "X:", name }, false));
        foreach (var drive in new [] { @"\\host\share", @"\\?\C:", @"\\.\C:", "D:\\", "Q", "1:", "A:\n" })
            Refused(() => LocalDatabases.ValidatePath(new [] { drive }, false));
        Refused(() => LocalDatabases.ValidatePath(new [] { "X:", "Arquivo.txt" }, true));
        foreach (var name in new []{ @"\Device\Mup\recurso", @"\Device\LanmanRedirector\Y:", @"\??\C:\dados", @"\Device\HarddiskVolume2\pasta" })
            Check(!WindowsFiles.LocalVolume(name));
        Check(WindowsFiles.LocalVolume(@"\Device\HarddiskVolume42"));
        Check(LocalDatabases.ValidatePath(new [] { "Z:", "Pasta", "Teste.GDB" },true) == @"Z:\Pasta\Teste.GDB");
        Check(args.Length == 1 && Path.GetFileName(args[0]).StartsWith("firebird-desktop-fixture-"));
        string folder = Path.GetFullPath(args[0]);
        string[] parts = folder.Split('\\');
        string device = WindowsFiles.Device(parts[0]);
        Check(WindowsFiles.LocalVolume(device));
        using (var root = WindowsFiles.Root(device)) Check(!root.IsInvalid);
        var sorted = new [] {
            new { name = "Pasta á", kind = "folder" },
            new { name = "Arquivo.GDB", kind = "file" },
            new { name = "Dados.fdb", kind = "file" },
            new { name = "Teste.ib", kind = "file" }
        };
        Check(Dispatch("list", parts) == Json.Serialize(new { entries = sorted }));
        string[] nested = parts.Concat(new [] { "Pasta á" }).ToArray();
        Check(Dispatch("list", nested) == "{\"entries\":[]}");
        foreach (var name in new []{ "Arquivo.GDB", "Dados.fdb", "Teste.ib" })
            Check(Dispatch("pick", parts.Concat(new [] { name }).ToArray()) ==
                Json.Serialize(new { path = Path.Combine(folder, name) }));
        foreach (var name in new []{ "ausente.fdb", "Dados.txt","Link.fdb","Link2.fdb" })
            Refused(() => Dispatch("pick", parts.Concat(new [] { name }).ToArray()));
        foreach (var name in new []{ "Atalho", "Bloqueado", "Dados.fdb" })
            Refused(() => Dispatch("list", parts.Concat(new [] { name }).ToArray()));
        Refused(() => Dispatch("pick", parts.Concat(new []{ "Atalho", "Fora.fdb" }).ToArray()));
    }
}
