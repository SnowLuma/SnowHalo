using System.IO.Pipes;
using System.Text;

namespace SnowHalo;

internal static class ManagerActivation
{
    private static string PipeName => $"{Program.AppName}.Activation";

    public static void Forward(string? protocolUri = null)
    {
        using var pipe = new NamedPipeClientStream(".", PipeName, PipeDirection.Out);
        pipe.Connect(1500);
        var payload = Encoding.UTF8.GetBytes((protocolUri ?? "") + "\n");
        pipe.Write(payload, 0, payload.Length);
        pipe.Flush();
    }

    public static async Task ListenAsync(ManagerWindow window, CancellationToken cancellationToken)
    {
        while (!cancellationToken.IsCancellationRequested)
        {
            try
            {
                using var pipe = new NamedPipeServerStream(
                    PipeName,
                    PipeDirection.In,
                    NamedPipeServerStream.MaxAllowedServerInstances,
                    PipeTransmissionMode.Byte,
                    PipeOptions.Asynchronous);
                await pipe.WaitForConnectionAsync(cancellationToken).ConfigureAwait(false);
                using var readCts = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
                readCts.CancelAfter(1000);
                using var reader = new StreamReader(pipe, Encoding.UTF8, leaveOpen: true);
                var uri = await reader.ReadLineAsync(readCts.Token).ConfigureAwait(false);
                window.RequestActivation(string.IsNullOrWhiteSpace(uri) ? null : uri);
            }
            catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested) { break; }
            catch (OperationCanceledException) { }
            catch (Exception error) when (error is IOException or ObjectDisposedException) { }
        }
    }
}
