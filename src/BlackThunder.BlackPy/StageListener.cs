using System.Net;
using System.Net.Sockets;
using Microsoft.AspNetCore.Server.Kestrel.Transport.Sockets;

namespace BlackThunder.BlackPy
{
    /// <summary>Keeps automatically chosen stage addresses the same across runs whenever possible.</summary>
    public static class StageListener
    {
        // Tabs can only reach each other on the same address, so a new stage can retire the ones left behind.
        public const int PreferredPort = 38217;

        public static Socket Bind(EndPoint endpoint) => Bind(endpoint, PreferredPort);
        public static Socket Bind(EndPoint endpoint, int preferredPort)
        {
            if (endpoint is IPEndPoint { Port: 0 } automatic)
            {
                try
                {
                    return SocketTransportOptions.CreateDefaultBoundListenSocket(
                        new IPEndPoint(automatic.Address, preferredPort));
                }
                catch (SocketException) { } // Used by another stage or program, or reserved by Windows.
            }

            return SocketTransportOptions.CreateDefaultBoundListenSocket(endpoint);
        }
    }
}
