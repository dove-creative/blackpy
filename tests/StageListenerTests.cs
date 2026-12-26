using System.Net;
using System.Net.Sockets;
using BlackThunder.BlackPy;
using NUnit.Framework;

namespace BlackThunder.BlackPy.Tests
{
    [TestFixture]
    public class StageListenerTests
    {
        [Test]
        public void AutomaticPortUsesThePreferredPortWhenItIsFree()
        {
            var preferred = FreePort();
            using var listener = StageListener.Bind(new IPEndPoint(IPAddress.Loopback, 0), preferred);
            Assert.That(listener.LocalEndPoint, Is.EqualTo(new IPEndPoint(IPAddress.Loopback, preferred)));
        }

        [Test]
        public void AutomaticPortFallsBackWhenThePreferredPortIsUsed()
        {
            var preferred = FreePort();
            using var running = StageListener.Bind(new IPEndPoint(IPAddress.Loopback, preferred));
            running.Listen();

            using var listener = StageListener.Bind(new IPEndPoint(IPAddress.Loopback, 0), preferred);
            var selected = (IPEndPoint)listener.LocalEndPoint!;
            Assert.That(selected.Address, Is.EqualTo(IPAddress.Loopback));
            Assert.That(selected.Port, Is.Not.Zero.And.Not.EqualTo(preferred));
        }

        [Test]
        public void RequestedPortIsNeverReplaced()
        {
            var requested = new IPEndPoint(IPAddress.Loopback, FreePort());
            using var listener = StageListener.Bind(requested, FreePort());
            listener.Listen();
            Assert.That(listener.LocalEndPoint, Is.EqualTo(requested));
            Assert.Throws<SocketException>(() => StageListener.Bind(requested, FreePort()));
        }

        private static int FreePort()
        {
            using var probe = new Socket(AddressFamily.InterNetwork, SocketType.Stream, ProtocolType.Tcp);
            probe.Bind(new IPEndPoint(IPAddress.Loopback, 0));
            return ((IPEndPoint)probe.LocalEndPoint!).Port;
        }
    }
}
