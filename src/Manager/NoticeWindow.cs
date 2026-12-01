namespace SnowHalo;

internal static class NoticeWindow
{
    public static void Display(string message, IWin32Window? owner = null)
    {
        if (owner is null)
            MessageBox.Show(message, Program.AppName, MessageBoxButtons.OK, MessageBoxIcon.Warning);
        else
            MessageBox.Show(owner, message, Program.AppName, MessageBoxButtons.OK, MessageBoxIcon.Warning);
    }
}
