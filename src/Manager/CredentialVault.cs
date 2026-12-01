using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;

namespace SnowHalo;

internal static class CredentialVault
{
    public const string AntigravityTarget = "gemini:antigravity";
    private const int CredTypeGeneric = 1;
    private const int CredPersistLocalMachine = 2;

    public static string? ReadGenericCredential(string target = AntigravityTarget)
    {
        if (!CredReadW(target, CredTypeGeneric, 0, out var credPtr))
        {
            int err = Marshal.GetLastWin32Error();
            if (err == 1168 /* ERROR_NOT_FOUND */) return null;
            throw new Win32Exception(err);
        }
        try
        {
            var cred = Marshal.PtrToStructure<CREDENTIALW>(credPtr);
            if (cred.CredentialBlob == IntPtr.Zero || cred.CredentialBlobSize <= 0) return null;
            var bytes = new byte[cred.CredentialBlobSize];
            Marshal.Copy(cred.CredentialBlob, bytes, 0, bytes.Length);
            return Encoding.UTF8.GetString(bytes);
        }
        finally
        {
            CredFree(credPtr);
        }
    }

    public static void WriteGenericCredential(string target, string userName, string secretUtf8)
    {
        var bytes = Encoding.UTF8.GetBytes(secretUtf8);
        var blob = Marshal.AllocHGlobal(bytes.Length);
        try
        {
            Marshal.Copy(bytes, 0, blob, bytes.Length);
            var cred = new CREDENTIALW
            {
                Flags = 0,
                Type = CredTypeGeneric,
                TargetName = target,
                UserName = userName,
                CredentialBlobSize = (uint)bytes.Length,
                CredentialBlob = blob,
                Persist = CredPersistLocalMachine
            };
            if (!CredWriteW(ref cred, 0))
                throw new Win32Exception(Marshal.GetLastWin32Error());
        }
        finally
        {
            Marshal.FreeHGlobal(blob);
        }
    }

    // Legacy DPAPI migration helper only; new saves are stored in plain JSON.
    public static string? TryUnprotectLegacyString(string cipherBase64)
    {
        if (string.IsNullOrEmpty(cipherBase64)) return null;
        try
        {
            var cipherBytes = Convert.FromBase64String(cipherBase64);
            var ptr = Marshal.AllocHGlobal(cipherBytes.Length);
            var outBlob = new DATA_BLOB();
            try
            {
                Marshal.Copy(cipherBytes, 0, ptr, cipherBytes.Length);
                var inBlob = new DATA_BLOB { cbData = (uint)cipherBytes.Length, pbData = ptr };
                if (!CryptUnprotectData(ref inBlob, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, 0x01, ref outBlob))
                    return null;
                var plain = new byte[outBlob.cbData];
                Marshal.Copy(outBlob.pbData, plain, 0, plain.Length);
                return Encoding.UTF8.GetString(plain);
            }
            finally
            {
                Marshal.FreeHGlobal(ptr);
                if (outBlob.pbData != IntPtr.Zero) LocalFree(outBlob.pbData);
            }
        }
        catch { return null; }
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct CREDENTIALW
    {
        public uint Flags;
        public uint Type;
        public string TargetName;
        public string? Comment;
        public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
        public uint CredentialBlobSize;
        public IntPtr CredentialBlob;
        public uint Persist;
        public uint AttributeCount;
        public IntPtr Attributes;
        public string? TargetAlias;
        public string? UserName;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct DATA_BLOB
    {
        public uint cbData;
        public IntPtr pbData;
    }

    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CredReadW(string target, int type, int reservedFlag, out IntPtr credentialPtr);

    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CredWriteW(ref CREDENTIALW userCredential, uint flags);

    [DllImport("advapi32.dll")]
    private static extern void CredFree(IntPtr buffer);

    [DllImport("crypt32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CryptUnprotectData(ref DATA_BLOB pDataIn, IntPtr ppszDataDescr, IntPtr pOptionalEntropy,
        IntPtr pvReserved, IntPtr pPromptStruct, uint dwFlags, ref DATA_BLOB pDataOut);

    [DllImport("kernel32.dll")]
    private static extern IntPtr LocalFree(IntPtr hMem);
}
