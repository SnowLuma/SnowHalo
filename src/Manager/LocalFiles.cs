using System.Text.Json;

namespace SnowHalo;

internal static class LocalFiles
{
    public static T? ReadJson<T>(string path, JsonSerializerOptions options) where T : class
    {
        try
        {
            using var stream = File.OpenRead(path);
            return JsonSerializer.Deserialize<T>(stream, options) ?? throw new JsonException();
        }
        catch (FileNotFoundException) { return null; }
        catch (DirectoryNotFoundException) { return null; }
    }

    public static string ReadText(string path)
    {
        try { return File.ReadAllText(path); }
        catch (FileNotFoundException) { return ""; }
        catch (DirectoryNotFoundException) { return ""; }
    }

    public static string? ReadJsonString(JsonElement el, string key) =>
        el.TryGetProperty(key, out var prop) && prop.ValueKind == JsonValueKind.String ? prop.GetString() : null;

    public static string? ReadJsonString(System.Text.Json.Nodes.JsonObject? obj, string key) =>
        obj?[key] is System.Text.Json.Nodes.JsonValue v && v.TryGetValue<string>(out var s) ? s : null;

    public static string RequireText(string? value, int maxLength, string error)
    {
        var text = value?.Trim() ?? "";
        if (text.Length == 0 || text.Length > maxLength || text.Any(char.IsControl))
            throw new UserError(error);
        return text;
    }

    public static void WriteText(string path, string text) =>
        WriteAtomically(path, temporary => File.WriteAllText(temporary, text));

    public static void WriteBytes(string path, byte[] bytes) =>
        WriteAtomically(path, temporary => File.WriteAllBytes(temporary, bytes));

    private static void WriteAtomically(string path, Action<string> write)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        var temporary = path + $".{Guid.NewGuid():N}.tmp";
        try
        {
            write(temporary);
            File.Move(temporary, path, overwrite: true);
        }
        finally { File.Delete(temporary); }
    }
}

internal sealed class UserError(string message) : Exception(message);
